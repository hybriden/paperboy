import { audit, resolveAiRuntimeConfig, setAiConfig } from "@paperboy/db";
import { AI_PROVIDERS, AI_REASONING_EFFORTS, AiConfigStatus, aiAssist, listAiModels } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorMessage } from "../../errors.js";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerAiSettingsRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ---------------------------- AI provider ------------------------------ */
  // Write-only AI provider config. The key is never returned — only whether one
  // is set, where it comes from (CMS DB vs env fallback), its last 4 chars,
  // plus the resolved provider/model/baseUrl. Admin-gated (user.manage).
  async function aiStatus(): Promise<z.infer<typeof AiConfigStatus>> {
    const cfg = await resolveAiRuntimeConfig(app.db, app.aiEnv);
    return {
      configured: Boolean(cfg.apiKey),
      source: cfg.source,
      provider: cfg.provider ?? "anthropic",
      last4: cfg.apiKey ? cfg.apiKey.slice(-4) : null,
      model: cfg.model || null,
      baseUrl: cfg.baseUrl ?? null,
      reasoningEffort: cfg.reasoningEffort ?? null,
    };
  }
  app.get(
    "/site/ai",
    { preHandler: [requirePermission("user.manage")], schema: { tags: ["manage"], response: { 200: AiConfigStatus } } },
    async () => aiStatus(),
  );
  app.post(
    "/site/ai",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      schema: {
        tags: ["manage"],
        body: z.object({
          provider: z.enum(AI_PROVIDERS).optional(),
          apiKey: z.string().max(400).nullable().optional(),
          model: z.string().max(120).nullable().optional(),
          baseUrl: z.string().max(400).nullable().optional(),
          reasoningEffort: z.enum(AI_REASONING_EFFORTS).nullable().optional(),
        }),
        response: { 200: AiConfigStatus },
      },
    },
    async (req) => {
      await setAiConfig(app.db, accessCtxOf(req), {
        provider: req.body.provider,
        apiKey: req.body.apiKey,
        model: req.body.model,
        baseUrl: req.body.baseUrl,
        reasoningEffort: req.body.reasoningEffort,
      });
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "site.ai_config",
        ip: req.ip,
        // Never log the key itself — only what changed.
        detail: {
          provider: req.body.provider ?? undefined,
          keySet: typeof req.body.apiKey === "string" && req.body.apiKey.trim().length > 0,
          keyCleared: req.body.apiKey === null || req.body.apiKey === "",
          model: req.body.model ?? undefined,
          baseUrl: req.body.baseUrl ?? undefined,
          reasoningEffort: req.body.reasoningEffort ?? undefined,
        },
      });
      return aiStatus();
    },
  );
  // A REAL end-to-end check: one tiny model call through the resolved config.
  // "Key present" (GET /site/ai) can't catch a wrong baseUrl or a bad model
  // name — the classic OpenAI-compatible misconfigs — so the panel's Test
  // button uses this and shows the provider's own error message on failure.
  app.post(
    "/site/ai/test",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        tags: ["manage"],
        response: { 200: z.object({ ok: z.boolean(), provider: z.enum(AI_PROVIDERS), model: z.string(), message: z.string().nullable() }) },
      },
    },
    async () => {
      const cfg = await resolveAiRuntimeConfig(app.db, app.aiEnv);
      if (!cfg.apiKey) {
        return { ok: false, provider: cfg.provider ?? "anthropic", model: cfg.model, message: "No API key configured — add one here or via the environment." };
      }
      try {
        // A model-REQUIRING task: "summarize" would silently degrade to the
        // offline fallback on provider failure and report a false ok.
        await aiAssist({ task: "rewrite", input: "ping", instruction: "Reply with the single word: pong" }, cfg);
        return { ok: true, provider: cfg.provider ?? "anthropic", model: cfg.model, message: null };
      } catch (err) {
        return { ok: false, provider: cfg.provider ?? "anthropic", model: cfg.model, message: errorMessage(err) };
      }
    },
  );
  // Probe the endpoint's model catalog (both dialects expose a listing) so the
  // panel's Model field can offer a searchable picker instead of blind typing —
  // essential on aggregator endpoints like OpenRouter with hundreds of models.
  // Same saved-config semantics as /test; a proxy without /models is reported
  // honestly, never treated as a config error.
  app.get(
    "/site/ai/models",
    {
      preHandler: [requirePermission("user.manage")],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["manage"],
        response: { 200: z.object({ ok: z.boolean(), provider: z.enum(AI_PROVIDERS), models: z.array(z.string()), message: z.string().nullable() }) },
      },
    },
    async () => {
      const cfg = await resolveAiRuntimeConfig(app.db, app.aiEnv);
      const provider = cfg.provider ?? "anthropic";
      if (!cfg.apiKey) {
        return { ok: false, provider, models: [], message: "No API key configured — save one first, then fetch the model list." };
      }
      try {
        const models = await listAiModels(cfg);
        return { ok: true, provider, models, message: null };
      } catch (err) {
        return {
          ok: false,
          provider,
          models: [],
          message: `Couldn't list models from the endpoint (${errorMessage(err)}) — it may not implement /models; type the model name manually.`,
        };
      }
    },
  );
}
