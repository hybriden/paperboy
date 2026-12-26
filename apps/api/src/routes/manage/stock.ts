import {
  audit,
  getStoredStockConfig,
  importStockImage,
  saveToUploadsDir,
  searchStockImages,
  setStockConfig,
} from "@paperboy/db";
import { Asset, STOCK_PROVIDERS, StockConfigStatus, StockSearchResult } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerStockRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ----------------------------- stock images --------------------------- */
  // Stock image provider (Unsplash first). Same write-only key handling as the
  // AI config: the key is never returned, only configured/source/last4.
  function keySource(stored: Awaited<ReturnType<typeof getStoredStockConfig>>): z.infer<typeof StockConfigStatus>["source"] {
    if (stored?.apiKey) return "db";
    if (app.stockConfig.unsplashKey) return "env";
    return stored?.undecryptable ? "undecryptable" : "none";
  }
  async function stockStatus(): Promise<z.infer<typeof StockConfigStatus>> {
    const stored = await getStoredStockConfig(app.db);
    const key = stored?.apiKey ?? app.stockConfig.unsplashKey;
    return {
      configured: Boolean(key),
      provider: stored?.provider ?? "unsplash",
      source: keySource(stored),
      last4: key ? key.slice(-4) : null,
    };
  }
  app.get(
    "/stock/config",
    { preHandler: [requirePermission("user.manage")], schema: { tags: ["manage"], response: { 200: StockConfigStatus } } },
    async () => stockStatus(),
  );
  app.post(
    "/stock/config",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      schema: {
        tags: ["manage"],
        body: z.object({ provider: z.enum(STOCK_PROVIDERS).optional(), apiKey: z.string().max(400).nullable().optional() }),
        response: { 200: StockConfigStatus },
      },
    },
    async (req) => {
      await setStockConfig(app.db, accessCtxOf(req), { provider: req.body.provider, apiKey: req.body.apiKey });
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "site.stock_config",
        ip: req.ip,
        // Never log the key itself — only what changed.
        detail: {
          keySet: typeof req.body.apiKey === "string" && req.body.apiKey.trim().length > 0,
          keyCleared: req.body.apiKey === null || req.body.apiKey === "",
          provider: req.body.provider,
        },
      });
      return stockStatus();
    },
  );
  app.get(
    "/stock/search",
    {
      preHandler: [requirePermission("content.read")],
      // Protects the provider's request budget (Unsplash demo keys: 50/hour).
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: { tags: ["manage"], querystring: z.object({ q: z.string().min(1).max(200) }), response: { 200: z.array(StockSearchResult) } },
    },
    async (req) => searchStockImages(app.db, accessCtxOf(req), req.query.q, app.stockConfig.unsplashKey),
  );
  app.post(
    "/stock/import",
    {
      preHandler: [requireCsrf, requirePermission("content.create")],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, // matches /assets upload
      schema: {
        tags: ["manage"],
        body: z.object({ providerId: z.string().min(1).max(200), alt: z.string().max(300).optional() }),
        response: { 200: Asset },
      },
    },
    async (req) => {
      const rec = await importStockImage(app.db, accessCtxOf(req), req.body, {
        envKey: app.stockConfig.unsplashKey,
        save: saveToUploadsDir(app.uploadsDir),
      });
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "asset.import",
        documentId: rec.documentId,
        ip: req.ip,
        detail: { provider: rec.sourceMeta?.provider, providerId: req.body.providerId, mime: rec.mime, size: rec.size },
      });
      return rec;
    },
  );
}
