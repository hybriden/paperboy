import { mkdirSync } from "node:fs";
import { safeErrSerializer } from "./logging.js";
import compress from "@fastify/compress";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import {
  AppError,
  PG_FOREIGN_KEY_VIOLATION,
  PG_INVALID_TEXT_REPRESENTATION,
  PG_UNIQUE_VIOLATION,
  audit,
  createDb,
  pgErrorCode,
  resolveSessionRequest,
  runAuditRetention,
  runScheduledPublish,
  runSessionRetention,
  runRedirectRetention,
  runOAuthClientRetention,
  runExperimentTicker,
  runMailDeliveryRetention,
  runSubmissionRetention,
  runWebhookDeliveryRetention,
  resolveMailConfig,
  resolveMailRuntimeConfig,
  sendDueMail,
} from "@paperboy/db";
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from "fastify";
import {
  type ZodTypeProvider,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { ZodError } from "zod";
import { isAdminSpaPath, registerAdminSpa } from "./admin-spa.js";
import { clientAddressOptions } from "./client-address.js";
import type { Env } from "./env.js";
import { errorField, errorMessage } from "./errors.js";
import { registerMcpForward } from "./mcp-forward.js";
import { registerAiRoutes } from "./routes/ai.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerDeliveryRoutes } from "./routes/delivery.js";
import { registerSubmitRoutes } from "./routes/submit.js";
import { registerRedirectRoutes } from "./routes/redirects.js";
import { registerExperimentRoutes } from "./routes/experiments.js";
import { registerTrafficRoutes } from "./routes/traffic.js";
import { oauthConfigFrom, registerOAuthRoutes } from "./routes/oauth.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerMediaRoutes } from "./routes/media.js";
import { registerManageRoutes } from "./routes/manage.js";
import { registerUploadRoutes } from "./routes/uploads.js";
import "./types.js";

export { stripForwardedPorts } from "./client-address.js";

export interface BuildOptions {
  env: Env;
  db?: FastifyInstance["db"];
}

export async function buildApp(opts: BuildOptions): Promise<FastifyInstance> {
  const { env } = opts;
  const serverOpts: FastifyServerOptions = {
    // Why: The default serializer logs a failed query's bound values, which include the session token.
    logger: env.NODE_ENV === "test" ? false : { level: "info", serializers: { err: safeErrSerializer } },
    ...clientAddressOptions(env.TRUST_PROXY),
  };
  const app = Fastify(serverOpts).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const openOwnDb = (): FastifyInstance["db"] => {
    const owned = createDb(env.DATABASE_URL, { max: env.DATABASE_POOL_MAX });
    app.addHook("onClose", async () => owned.sql.end());
    return owned.db;
  };
  const db = opts.db ?? openOwnDb();
  app.decorate("db", db);
  app.decorate("cookieSecure", env.COOKIE_SECURE);
  app.decorate("cookieName", env.COOKIE_SECURE ? "__Host-paperboy_sid" : "paperboy_sid");
  app.decorate("corsOrigin", env.CORS_ORIGIN);
  app.decorate("sessionSecret", env.SESSION_SECRET);
  app.decorate("loginRateMax", env.NODE_ENV === "test" ? 100_000 : env.LOGIN_RATE_MAX);
  app.decorate("deliveryRateMax", env.DELIVERY_RATE_MAX);

  mkdirSync(env.UPLOADS_DIR, { recursive: true });
  process.env.MEDIA_PUBLIC_BASE = env.MEDIA_PUBLIC_BASE;
  app.decorate("uploadsDir", env.UPLOADS_DIR);
  app.decorate("previewSecret", env.PREVIEW_SECRET);

  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    if (env.COOKIE_SECURE) reply.header("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  });
  app.decorate("aiEnv", {
    AI_PROVIDER: env.AI_PROVIDER,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    OPENAI_BASE_URL: env.OPENAI_BASE_URL,
    AI_MODEL: env.AI_MODEL,
  });
  app.decorate("stockConfig", { unsplashKey: env.UNSPLASH_ACCESS_KEY });
  app.decorate("formConfig", {
    turnstileSecret: env.TURNSTILE_SECRET_KEY,
    submitRateMax: env.NODE_ENV === "test" ? 100_000 : env.FORM_SUBMIT_RATE_MAX,
    retentionDays: env.SUBMISSION_RETENTION_DAYS,
  });
  const adminUrl = env.PUBLIC_URL ?? env.CORS_ORIGIN;
  app.decorate("mailEnv", { env: resolveMailConfig(env, adminUrl), adminUrl, maxPerFormPerHour: env.MAIL_MAX_PER_FORM_PER_HOUR });

  await app.register(cookie, { secret: env.SESSION_SECRET });
  await app.register(cors, { origin: env.CORS_ORIGIN, credentials: true });
  await app.register(compress, { encodings: ["gzip"] });
  await app.register(multipart, {
    limits: { files: 1, fileSize: 5 * 1024 * 1024, fields: 5, fieldNameSize: 100, fieldSize: 1024 },
  });
  await app.register(fastifyStatic, {
    root: env.UPLOADS_DIR,
    prefix: "/api/v1/media/",
    decorateReply: false,
    index: false,
    dotfiles: "deny",
    setHeaders: (res, path) => {
      res.header("X-Content-Type-Options", "nosniff");
      res.header("Cache-Control", "public, max-age=31536000, immutable");
      if (path.toLowerCase().endsWith(".pdf")) res.header("Content-Disposition", "attachment");
    },
  });
  await app.register(rateLimit, {
    global: true,
    max: env.NODE_ENV === "test" ? 100_000 : env.RATE_LIMIT_MAX,
    timeWindow: "1 minute",
    // Why: The exemption is decided on the matched route, because other spellings of an API URL would otherwise escape the rate limit.
    ...(env.ADMIN_DIST_DIR ? { allowList: (req: FastifyRequest) => isAdminSpaPath(req.routeOptions.url ?? req.url) } : {}),
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Paperboy API", version: "0.1.0", description: "Headless CMS — Management + Delivery API" },
      tags: [
        { name: "health", description: "Liveness and readiness probes" },
        { name: "auth", description: "Authentication" },
        { name: "manage", description: "Management API (authenticated)" },
        { name: "ai", description: "AI editorial assistant" },
        { name: "delivery", description: "Delivery API (read-only, key-scoped)" },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUI, { routePrefix: "/api/docs" });

  app.decorateRequest("user", null);
  app.decorateRequest("accessCtx", null);
  app.decorateRequest("sessionToken", null);
  app.decorateRequest("sessionCsrf", null);
  app.addHook("onRequest", async (req) => {
    const token = req.cookies[app.cookieName];
    if (!token) return;
    const siteHeader = req.headers["x-paperboy-site"];
    const auth = await resolveSessionRequest(db, token, typeof siteHeader === "string" && siteHeader ? siteHeader : undefined);
    if (!auth) return;
    req.sessionToken = token;
    req.sessionCsrf = auth.csrfToken;
    req.user = auth.user;
    req.accessCtx = { ...auth.accessCtx, via: "web" };
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.status).send({ error: err.code, message: err.message, ...(err.fields?.length ? { fields: err.fields } : {}) });
    }
    if (err instanceof ZodError) {
      return reply.code(422).send({ error: "validation_error", message: err.message, issues: err.issues });
    }
    const sc = errorField(err, "statusCode");
    if (sc === 429) {
      return reply.code(429).send({ error: "rate_limited", message: "Too many requests" });
    }
    if (errorField(err, "validation")) {
      return reply.code(422).send({ error: "validation_error", message: errorMessage(err) });
    }
    if (typeof sc === "number" && sc >= 400 && sc < 500) {
      return reply.code(sc).send({ error: "request_error", message: errorMessage(err) });
    }
    switch (pgErrorCode(err)) {
      case PG_UNIQUE_VIOLATION:
        return reply.code(409).send({ error: "conflict", message: "A record with the same unique value already exists — re-read and retry with a different value." });
      case PG_FOREIGN_KEY_VIOLATION:
        return reply.code(409).send({ error: "conflict", message: "The record is referenced by other rows (or references one that does not exist) — remove the dependents first." });
      case PG_INVALID_TEXT_REPRESENTATION:
        return reply.code(400).send({ error: "bad_request", message: "A value has the wrong format for its column (e.g. text where a number or id is expected)." });
      default:
        break;
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: "internal_error", message: "Internal server error" });
  });

  await app.register(registerHealthRoutes);
  await app.register(registerAuthRoutes, { prefix: "/api/v1/auth" });
  await app.register(registerManageRoutes, { prefix: "/api/v1/manage" });
  await app.register(registerRedirectRoutes, { prefix: "/api/v1/manage" });
  await app.register(registerExperimentRoutes, { prefix: "/api/v1/manage" });
  await app.register(registerAiRoutes, { prefix: "/api/v1/ai" });
  await app.register(registerDeliveryRoutes, { prefix: "/api/v1/delivery" });
  await app.register(registerSubmitRoutes, { prefix: "/api/v1/delivery" });
  await app.register(registerTrafficRoutes, { prefix: "/api/v1/delivery" });
  await app.register(registerMediaRoutes);
  await app.register(registerOAuthRoutes, { config: oauthConfigFrom(env) });
  await app.register(registerUploadRoutes, { uploadsDir: env.UPLOADS_DIR });
  if (env.MCP_UPSTREAM_URL) await registerMcpForward(app, env.MCP_UPSTREAM_URL);
  if (env.ADMIN_DIST_DIR) await registerAdminSpa(app, env.ADMIN_DIST_DIR);

  if (env.NODE_ENV !== "test") {
    // Why: On a slow database a run can outlive its interval, and a second run must not stack on top of it.
    const ticker = (label: string, run: () => Promise<void>, everyMs: number): void => {
      let inFlight: Promise<void> | null = null;
      const tick = (): void => {
        if (inFlight) return;
        inFlight = run()
          .catch((err: unknown) => app.log.error({ err }, `${label} failed`))
          .finally(() => (inFlight = null));
      };
      tick();
      const timer = setInterval(tick, everyMs).unref();
      app.addHook("onClose", async () => clearInterval(timer));
    };

    ticker(
      "scheduled publish",
      async () => {
        await runScheduledPublish(db);
      },
      60_000,
    );

    ticker(
      "experiments",
      async () => {
        const { ended, statsSwept } = await runExperimentTicker(db);
        for (const e of ended) await audit(db, { siteId: e.siteId, action: "experiment.end", documentId: e.documentId, detail: { id: e.id, reason: e.reason } });
        if (statsSwept > 0) app.log.info({ deleted: statsSwept }, "old experiment counts pruned");
      },
      60_000,
    );

    ticker(
      "form email",
      async () => {
        const { config } = await resolveMailRuntimeConfig(db, app.mailEnv);
        if (!config) return;
        const r = await sendDueMail(db, config);
        if (r.sent || r.failed || r.retrying) app.log.info(r, "form email sent");
      },
      60_000,
    );

    ticker(
      "retention sweep",
      async () => {
        const { deleted } = await runSubmissionRetention(db);
        if (deleted > 0) {
          app.log.info({ deleted }, "form submissions deleted by retention policy");
          await audit(db, { action: "form.retention_sweep", detail: { deleted } });
        }
        const wh = await runWebhookDeliveryRetention(db, env.WEBHOOK_DELIVERY_RETENTION_DAYS);
        if (wh.deleted > 0) app.log.info({ deleted: wh.deleted }, "webhook deliveries pruned by retention policy");
        const ml = await runMailDeliveryRetention(db);
        if (ml.deleted > 0) app.log.info({ deleted: ml.deleted }, "form email deliveries pruned");
        const au = await runAuditRetention(db, env.AUDIT_RETENTION_DAYS);
        if (au.deleted > 0) app.log.info({ deleted: au.deleted }, "audit rows pruned by retention policy");
        const se = await runSessionRetention(db);
        if (se.deleted > 0) app.log.info({ deleted: se.deleted }, "expired sessions pruned");
        const nf = await runRedirectRetention(db);
        if (nf.notFoundSwept > 0) app.log.info({ deleted: nf.notFoundSwept }, "404 log pruned");
        const oc = await runOAuthClientRetention(db);
        if (oc.deleted > 0) app.log.info({ deleted: oc.deleted }, "unused OAuth clients pruned");
      },
      3_600_000,
    );
  }

  return app;
}
