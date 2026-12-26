import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import sharp from "sharp";
import { z } from "zod";
import { AI_RESULT_PROVIDERS, AI_TASKS, AiUnavailableError, aiAssist, aiImageAltText, aiTranslateBatch } from "@paperboy/shared";
import { AppError, getAssetRow, resolveAiRuntimeConfig, resolveDefaultLocale } from "@paperboy/db";
import { runContentAgent } from "../agent.js";
import { accessCtxOf, requireAuth, requireCsrf, requirePermission } from "../security.js";
import { MAX_INPUT_PIXELS } from "./media.js";

/**
 * AI editorial assistant. One endpoint, several editor-facing tasks (SEO title/
 * description, summarise, improve, alt text, translate). Authenticated +
 * CSRF-protected + rate-limited; requires content.update (an editing verb).
 */
export async function registerAiRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  app.addHook("preHandler", requireAuth);

  // Resolve the provider config at request time: a config stored in the CMS
  // (Settings → AI provider) overrides the env fallbacks, so it can be changed without
  // restarting the api. Key/provider/baseUrl resolve as a UNIT — see
  // resolveAiRuntimeConfig for the binding rules.
  const resolveAiConfig = () => resolveAiRuntimeConfig(app.db, app.aiEnv);

  app.get(
    "/status",
    { schema: { tags: ["ai"], response: { 200: z.object({ enabled: z.boolean(), tasks: z.array(z.string()) }) } } },
    async () => ({ enabled: Boolean((await resolveAiConfig()).apiKey), tasks: [...AI_TASKS] }),
  );

  app.post(
    "/assist",
    {
      preHandler: [requireCsrf, requirePermission("content.update")],
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        tags: ["ai"],
        body: z.object({
          task: z.enum(AI_TASKS),
          input: z.string().min(1).max(20_000),
          targetLocale: z.string().max(40).optional(),
          instruction: z.string().max(500).optional(),
          context: z.string().max(4000).optional(),
        }),
        response: {
          200: z.object({ result: z.string(), provider: z.enum(AI_RESULT_PROVIDERS) }),
          409: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      try {
        return await aiAssist(req.body, await resolveAiConfig());
      } catch (err) {
        if (err instanceof AiUnavailableError) return reply.code(409).send({ error: "ai_unavailable", message: err.message });
        throw err;
      }
    },
  );

  // Alt text from the ACTUAL IMAGE (vision) — never from the filename. The
  // asset is loaded site-partitioned, downscaled server-side, and sent to the
  // model as an image content block. Requires a configured key (409 without).
  app.post(
    "/alt-text",
    {
      preHandler: [requireCsrf, requirePermission("content.update")],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["ai"],
        body: z.object({ documentId: z.string().min(1).max(64) }),
        response: {
          200: z.object({ result: z.string(), provider: z.enum(AI_RESULT_PROVIDERS) }),
          400: z.object({ error: z.string(), message: z.string() }),
          404: z.object({ error: z.string(), message: z.string() }),
          409: z.object({ error: z.string(), message: z.string() }),
          413: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const cfg = await resolveAiConfig();
      if (!cfg.apiKey) {
        return reply.code(409).send({ error: "ai_unavailable", message: new AiUnavailableError().message });
      }
      const row = await getAssetRow(app.db, req.body.documentId, accessCtxOf(req).siteId);
      if (!row) return reply.code(404).send({ error: "not_found", message: "Asset not found" });
      if (!row.mime.startsWith("image/") || row.mime === "image/svg+xml") {
        return reply.code(400).send({ error: "not_an_image", message: `Alt text needs a raster image; this asset is ${row.mime}.` });
      }
      // basename() guards against a hostile url value; files are stored flat
      // under uploadsDir with server-generated names.
      const file = await readFile(join(app.uploadsDir, basename(row.url)));
      // Downscale before sending: vision quality saturates well below original
      // resolution, and request size/cost scale with pixels. Same decoded-pixel
      // cap as the media transforms: the upload route only sniffs magic bytes, so
      // a decompression bomb reaches this decode otherwise.
      let small: Buffer;
      try {
        small = await sharp(file, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS })
          .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
      } catch (err) {
        if (err instanceof Error && /pixel limit/i.test(err.message)) {
          return reply.code(413).send({
            error: "image_too_large",
            message: `This image declares more than ${MAX_INPUT_PIXELS.toLocaleString("en-US")} pixels, which exceeds the decode limit — upload a smaller rendition (≤ 6000×4000) and try again.`,
          });
        }
        throw err;
      }
      try {
        return await aiImageAltText(
          { imageBase64: small.toString("base64"), mediaType: "image/jpeg", filename: row.filename },
          cfg,
        );
      } catch (err) {
        if (err instanceof AiUnavailableError) return reply.code(409).send({ error: "ai_unavailable", message: err.message });
        throw err;
      }
    },
  );

  // Batch translation — a whole page's text fields in ONE request (instead of one
  // /assist call per field, which trips the rate limit on large pages).
  app.post(
    "/translate",
    {
      preHandler: [requireCsrf, requirePermission("content.update")],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["ai"],
        body: z
          .object({
            texts: z.array(z.string().max(20_000)).max(100),
            targetLocale: z.string().min(1).max(40),
          })
          // Bound model spend: the per-item (20k) × per-batch (100) limits otherwise
          // allow ~2M chars of model input per call. Cap the TOTAL (S3-L2).
          .refine((b) => b.texts.reduce((n, t) => n + t.length, 0) <= 200_000, {
            error: "Total text to translate exceeds 200000 characters — split into smaller batches",
            path: ["texts"],
          }),
        response: {
          200: z.object({ results: z.array(z.string()), provider: z.enum(AI_RESULT_PROVIDERS) }),
          409: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      try {
        return await aiTranslateBatch(req.body.texts, req.body.targetLocale, await resolveAiConfig());
      } catch (err) {
        if (err instanceof AiUnavailableError) return reply.code(409).send({ error: "ai_unavailable", message: err.message });
        throw err; // a provider failure: the global handler logs and sanitizes it (rule #6)
      }
    },
  );

  // The content agent ("Build from brief"): a server-side tool-use loop that
  // creates DRAFTS as the signed-in user (its tool registry has no publish/
  // delete tools — structural guardrail, see agent.ts). Streams progress as
  // Server-Sent Events so the editor watches the work happen.
  app.post(
    "/agent",
    {
      preHandler: [requireCsrf, requirePermission("content.create")],
      // Same test-mode lift as the global limiter/loginRateMax: the suite runs
      // several scripted agent conversations from one IP inside the window.
      config: { rateLimit: { max: process.env.NODE_ENV === "test" ? 100_000 : 5, timeWindow: "5 minutes" } },
      schema: {
        tags: ["ai"],
        body: z.object({
          brief: z.string().min(10).max(4000),
          parentId: z.string().nullable().optional(),
          // Optional, not defaulted to "en": the handler resolves the active
          // site's default locale so a non-English instance isn't pinned to en.
          locale: z.string().max(40).optional(),
        }),
        // The 200 is a hijacked SSE stream, so only the refusal has a JSON shape.
        response: { 409: z.object({ error: z.string() }) },
      },
    },
    async (req, reply) => {
      const cfg = await resolveAiConfig();
      if (!cfg.apiKey) {
        return reply.code(409).send({ error: "AI provider is not configured (Settings → AI provider)." });
      }
      // SSE: take over the raw socket. X-Accel-Buffering disables reverse-proxy
      // buffering (nginx and kin, if one sits in front) so events arrive as they happen.
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      const send = (ev: unknown) => reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
      // A closed tab must stop the loop: without this the run kept calling the
      // model and creating drafts for up to four minutes after the editor left.
      const abort = new AbortController();
      reply.raw.on("close", () => abort.abort());
      try {
        await runContentAgent(
          // via:"agent" — drafts the brief-builder writes are agent provenance:
          // versions record created_via='agent' and carry the needs-review flag.
          {
            db: app.db,
            ctx: { ...accessCtxOf(req), via: "agent" },
            cfg,
            emit: send,
            signal: abort.signal,
            onError: (err) => req.log.error({ err }, "agent run stopped by a provider error"),
          },
          req.body.brief,
          {
            parentId: req.body.parentId ?? null,
            locale: req.body.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId)),
          },
        );
      } catch (err) {
        // This SSE route bypasses the global 500 sanitizer. Only forward AppError
        // messages (intentional, self-teaching); collapse anything else to a generic
        // string and log it, so an unexpected internal error can't leak past (L2).
        // (Per-tool errors are handled inside the loop and are not seen here.)
        req.log.error({ err }, "agent stream error");
        send({ type: "error", text: err instanceof AppError ? err.message : "Agent failed" });
      } finally {
        reply.raw.end();
      }
    },
  );
}
