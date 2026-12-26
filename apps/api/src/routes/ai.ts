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

export async function registerAiRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  app.addHook("preHandler", requireAuth);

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
      const file = await readFile(join(app.uploadsDir, basename(row.url)));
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
        throw err;
      }
    },
  );

  app.post(
    "/agent",
    {
      preHandler: [requireCsrf, requirePermission("content.create")],
      config: { rateLimit: { max: process.env.NODE_ENV === "test" ? 100_000 : 5, timeWindow: "5 minutes" } },
      schema: {
        tags: ["ai"],
        body: z.object({
          brief: z.string().min(10).max(4000),
          parentId: z.string().nullable().optional(),
          locale: z.string().max(40).optional(),
        }),
        response: { 409: z.object({ error: z.string() }) },
      },
    },
    async (req, reply) => {
      const cfg = await resolveAiConfig();
      if (!cfg.apiKey) {
        return reply.code(409).send({ error: "AI provider is not configured (Settings → AI provider)." });
      }
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      const send = (ev: unknown) => reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
      const abort = new AbortController();
      reply.raw.on("close", () => abort.abort());
      try {
        await runContentAgent(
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
        // Why: A hijacked stream bypasses the global error handler, so an internal error message would otherwise reach the browser.
        req.log.error({ err }, "agent stream error");
        send({ type: "error", text: err instanceof AppError ? err.message : "Agent failed" });
      } finally {
        reply.raw.end();
      }
    },
  );
}
