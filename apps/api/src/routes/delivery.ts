import { createHash } from "node:crypto";
import {
  AppError,
  buildRedirectManifest,
  type Perspective,
  deliveryGetById,
  deliveryGetByPath,
  deliveryGetBySlug,
  deliveryGlobal,
  deliveryList,
  deliveryPages,
  deliverySearch,
  deliveryStartPage,
  getSiteById,
  resolveDefaultLocale,
  verifyDeliveryKeyWithEpoch,
} from "@paperboy/db";
import { DeliveryContent, LocalePrefix, buildLlmsTxt, buildRobotsTxt, buildSecurityTxt, buildSitemapXml, parseSeoFilesConfig } from "@paperboy/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { type DeliveryCache, createDeliveryCache } from "../delivery-cache.js";
import { deliverySiteOf, perspectiveOf } from "../security.js";

const UNCACHED = new Set(["redirects", "robots.txt", "sitemap.xml", "llms.txt", "security.txt", "indexnow.txt"]);

async function resolveCredential(
  app: FastifyInstance,
  req: FastifyRequest,
): Promise<{ perspective: Perspective; siteId: string; epoch: string }> {
  const auth = req.headers.authorization;
  let key = "";
  if (auth?.startsWith("Bearer ")) key = auth.slice(7).trim();
  else if (typeof req.headers["x-api-key"] === "string") key = req.headers["x-api-key"];
  const resolved = await verifyDeliveryKeyWithEpoch(app.db, key);
  if (!resolved) {
    throw new AppError(401, "unauthorized", "Invalid or missing API key");
  }
  return { perspective: resolved.type === "public" ? "published" : "preview", siteId: resolved.siteId, epoch: resolved.epoch };
}

function setCacheHeaders(reply: FastifyReply, perspective: Perspective, cv: number): void {
  if (perspective === "preview") {
    reply.header("Cache-Control", "private, no-store");
  } else {
    reply.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    reply.header("ETag", `W/"cv-${cv}"`);
    // Why: The key selects the site and the perspective, so a shared cache without this would serve one site's payload to another.
    reply.header("Vary", "Authorization, X-Api-Key");
  }
}

const PopulateQuery = z.object({
  locale: z.string().optional(),
  populate: z.coerce.number().min(0).max(100).optional(),
});

function notModified(req: FastifyRequest, perspective: Perspective, cv: number): boolean {
  return perspective === "published" && req.headers["if-none-match"] === `W/"cv-${cv}"`;
}

function deliverItem<T extends { cv: number }>(
  cache: DeliveryCache,
  req: FastifyRequest,
  reply: FastifyReply,
  perspective: Perspective,
  result: T,
): T | FastifyReply {
  setCacheHeaders(reply, perspective, result.cv);
  cache.conditional(req);
  if (notModified(req, perspective, result.cv)) {
    cache.store(req, reply, result);
    return reply.code(304).send(undefined);
  }
  return result;
}

export async function registerDeliveryRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const reads = { max: app.deliveryRateMax, timeWindow: "1 minute" };

  // Why: An onRequest hook runs before the rate limiter, which would leave guessing of delivery keys unlimited.
  const cache = createDeliveryCache();
  app.addHook("onClose", async () => cache.unsubscribe());
  app.addHook("preHandler", async (req, reply) => {
    const { perspective, siteId, epoch } = await resolveCredential(app, req);
    req.perspective = perspective;
    req.deliverySiteId = siteId;
    const cacheable = req.method === "GET" && perspective === "published" && !UNCACHED.has(req.routeOptions.url?.split("/").pop() ?? "");
    const hit = cacheable && cache.serve(req, reply, epoch);
    const missed = cacheable ? "miss" : "off";
    reply.log = reply.log.child({ site: siteId, cache: hit ? "hit" : missed });
    if (hit) return reply;
  });
  app.addHook("preSerialization", async (req, reply, payload) => {
    cache.store(req, reply, payload);
    return payload;
  });

  app.get(
    "/content",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        querystring: PopulateQuery.extend({
          type: z.string().optional(),
          parentId: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
          offset: z.coerce.number().int().min(0).optional(),
          sort: z
            .string()
            .regex(
              /^-?(name|createdAt|publishedAt|modifiedAt|data\.[A-Za-z0-9_]+)$/,
              "sort must be name, createdAt (made in the CMS), publishedAt (first published), modifiedAt (last published change) or data.<field>, optionally prefixed with -",
            )
            .optional(),
        }).catchall(z.string()),
        response: {
          200: z.object({ items: z.array(DeliveryContent), cv: z.number(), total: z.number() }),
          400: z.object({ error: z.string(), message: z.string().optional() }),
        },
      },
    },
    async (req, reply) => {
      if (!req.query.type && !req.query.parentId) {
        return reply.code(400).send({ error: "Provide a type and/or a parentId." });
      }
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const filter: Record<string, string> = Object.fromEntries(
        Object.entries(req.query).flatMap(([k, v]) => (k.startsWith("data.") && typeof v === "string" ? [[k.slice(5), v]] : [])),
      );
      const { items, total } = await deliveryList(app.db, perspective, deliverySiteOf(req), req.query.type, locale, req.query.populate, req.query.parentId, {
        limit: req.query.limit,
        offset: req.query.offset,
        sort: req.query.sort,
        filter,
      });
      const maxCv = items.reduce((m, i) => Math.max(m, i.cv), 0);
      setCacheHeaders(reply, perspective, maxCv);
      reply.header("X-Total-Count", String(total));
      return { items, cv: maxCv, total };
    },
  );

  app.get(
    "/search",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        querystring: z.object({
          q: z.string().min(1).max(200),
          type: z.string().optional(),
          locale: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
        response: { 200: z.object({ items: z.array(DeliveryContent), total: z.number() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const { items, total } = await deliverySearch(app.db, perspective, deliverySiteOf(req), req.query.q, (req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)))), req.query.type, req.query.limit);
      reply.header("Cache-Control", perspective === "preview" ? "private, no-store" : "public, max-age=30");
      if (perspective !== "preview") reply.header("Vary", "Authorization, X-Api-Key");
      return { items, total };
    },
  );

  app.get(
    "/start",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        querystring: PopulateQuery,
        response: { 200: DeliveryContent, 404: z.object({ error: z.string(), message: z.string() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const result = await deliveryStartPage(app.db, perspective, deliverySiteOf(req), locale, req.query.populate);
      if (!result) return reply.code(404).send({ error: "not_found", message: "No start page configured" });
      return deliverItem(cache, req, reply, perspective, result);
    },
  );

  app.get(
    "/content/by-slug",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        querystring: PopulateQuery.extend({ slug: z.string() }),
        response: { 200: DeliveryContent, 404: z.object({ error: z.string(), message: z.string() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const result = await deliveryGetBySlug(app.db, perspective, deliverySiteOf(req), req.query.slug, locale, req.query.populate);
      if (!result) return reply.code(404).send({ error: "not_found", message: "No published content for that slug" });
      return deliverItem(cache, req, reply, perspective, result);
    },
  );

  app.get(
    "/content/by-path",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        querystring: PopulateQuery.extend({ path: z.string() }),
        response: { 200: DeliveryContent, 404: z.object({ error: z.string(), message: z.string() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const segments = req.query.path.split("/").filter(Boolean);
      const result = await deliveryGetByPath(app.db, perspective, deliverySiteOf(req), segments, locale, req.query.populate);
      if (!result) return reply.code(404).send({ error: "not_found", message: "No content at that path" });
      return deliverItem(cache, req, reply, perspective, result);
    },
  );

  app.get(
    "/content/:documentId",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        params: z.object({ documentId: z.string() }),
        querystring: PopulateQuery,
        response: { 200: DeliveryContent, 404: z.object({ error: z.string(), message: z.string() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const result = await deliveryGetById(app.db, perspective, deliverySiteOf(req), req.params.documentId, locale, req.query.populate);
      if (!result) return reply.code(404).send({ error: "not_found", message: "Not found or not published" });
      return deliverItem(cache, req, reply, perspective, result);
    },
  );

  app.get(
    "/globals/:type",
    {
      config: { rateLimit: reads },
      schema: {
        tags: ["delivery"],
        params: z.object({ type: z.string() }),
        querystring: z.object({ locale: z.string().optional() }),
        response: { 200: DeliveryContent, 404: z.object({ error: z.string(), message: z.string() }) },
      },
    },
    async (req, reply) => {
      const perspective = perspectiveOf(req);
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, deliverySiteOf(req)));
      const global = await deliveryGlobal(app.db, perspective, deliverySiteOf(req), req.params.type, locale);
      if (!global) return reply.code(404).send({ error: "not_found", message: "No such global" });
      setCacheHeaders(reply, perspective, global.cv);
      return global;
    },
  );

  const PublicPageOut = z.object({
    documentId: z.string(),
    type: z.string(),
    name: z.string(),
    locale: z.string(),
    urlPath: z.string(),
    lastmod: z.string(),
    noIndex: z.boolean(),
    description: z.string().optional(),
  });
  app.get(
    "/pages",
    {
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
      schema: { tags: ["delivery"], response: { 200: z.object({ pages: z.array(PublicPageOut), cv: z.number() }) } },
    },
    async (req, reply) => {
      const result = await deliveryPages(app.db, perspectiveOf(req), deliverySiteOf(req));
      setCacheHeaders(reply, perspectiveOf(req), result.cv);
      return result;
    },
  );

  async function siteFiles(req: FastifyRequest) {
    const s = await getSiteById(app.db, deliverySiteOf(req));
    const scheme = s ? { localePrefix: LocalePrefix.catch("always").parse(s.localePrefix), defaultLocale: s.defaultLocale } : undefined;
    return { site: s, cfg: parseSeoFilesConfig(s?.seoFiles), base: s?.canonicalBaseUrl ?? null, scheme };
  }
  function textFileHeaders(reply: FastifyReply, perspective: Perspective, contentType: string, cv?: number): void {
    reply.type(contentType);
    reply.header("Cache-Control", perspective === "preview" ? "private, no-store" : "public, max-age=300, stale-while-revalidate=600");
    if (perspective === "published" && cv !== undefined) reply.header("ETag", `W/"cv-${cv}"`);
    reply.header("Vary", "Authorization, X-Api-Key");
  }
  // Why: The highest cv does not change when site settings change or a page is withdrawn, so crawlers kept getting 304 for stale files.
  function sendGeneratedFile(req: FastifyRequest, reply: FastifyReply, body: string): string | FastifyReply {
    if (req.perspective !== "published") return body;
    const etag = `W/"sha-${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    reply.header("ETag", etag);
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    return body;
  }
  const needsBase = (file: string) =>
    new AppError(
      409,
      "not_configured",
      `${file} needs absolute URLs — set the site's Canonical base URL (the public origin, e.g. https://www.example.com) in Settings → General first.`,
    );
  const PREVIEW_ROBOTS = "User-agent: *\nDisallow: /\n";
  const advertisablePages = (req: FastifyRequest) =>
    req.perspective === "preview" ? Promise.resolve({ pages: [], cv: 0 }) : deliveryPages(app.db, perspectiveOf(req), deliverySiteOf(req));

  app.get(
    "/redirects",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"], summary: "Redirect rules for this site (apply only where no page answers)" } },
    async (req, reply) => {
      const manifest = await buildRedirectManifest(app.db, deliverySiteOf(req));
      textFileHeaders(reply, perspectiveOf(req), "application/json; charset=utf-8");
      reply.header("Cache-Control", req.perspective === "preview" ? "private, no-store" : "public, max-age=60, stale-while-revalidate=300");
      return sendGeneratedFile(req, reply, JSON.stringify(manifest));
    },
  );

  app.get(
    "/robots.txt",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"] } },
    async (req, reply) => {
      const { cfg, base } = await siteFiles(req);
      textFileHeaders(reply, perspectiveOf(req), "text/plain; charset=utf-8");
      if (req.perspective === "preview") return PREVIEW_ROBOTS;
      return buildRobotsTxt({ canonicalBaseUrl: base, robotsExtra: cfg.robotsExtra });
    },
  );
  app.get(
    "/sitemap.xml",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"] } },
    async (req, reply) => {
      const { base, scheme } = await siteFiles(req);
      if (!base) throw needsBase("sitemap.xml");
      const { pages } = await advertisablePages(req);
      const body = buildSitemapXml(pages, base, scheme);
      textFileHeaders(reply, perspectiveOf(req), "application/xml; charset=utf-8");
      return sendGeneratedFile(req, reply, body);
    },
  );
  app.get(
    "/llms.txt",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"] } },
    async (req, reply) => {
      const { site, cfg, base, scheme } = await siteFiles(req);
      textFileHeaders(reply, perspectiveOf(req), "text/plain; charset=utf-8");
      if (cfg.llmsOverride?.trim()) return buildLlmsTxt({ siteName: "", canonicalBaseUrl: "", defaultLocale: "", pages: [], override: cfg.llmsOverride });
      if (!base) throw needsBase("llms.txt");
      const { pages } = await advertisablePages(req);
      const body = buildLlmsTxt({
        siteName: site?.name ?? "",
        canonicalBaseUrl: base,
        defaultLocale: site?.defaultLocale ?? "en",
        pages,
        summary: cfg.llmsSummary,
        scheme,
      });
      return sendGeneratedFile(req, reply, body);
    },
  );
  app.get(
    "/security.txt",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"] } },
    async (req, reply) => {
      const { cfg, base } = await siteFiles(req);
      const body = buildSecurityTxt({ ...cfg, canonicalBaseUrl: base });
      if (body === null) {
        throw new AppError(
          404,
          "not_configured",
          "security.txt is not configured — RFC 9116 requires a Contact. Set one (email or https: URL) in Settings → General → Public files.",
        );
      }
      textFileHeaders(reply, perspectiveOf(req), "text/plain; charset=utf-8");
      return body;
    },
  );
  app.get(
    "/indexnow.txt",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["delivery"] } },
    async (req, reply) => {
      const { cfg } = await siteFiles(req);
      if (!cfg.indexNowKey) {
        throw new AppError(404, "not_configured", "IndexNow is off for this site. Switch it on in Settings → General → Public files.");
      }
      textFileHeaders(reply, perspectiveOf(req), "text/plain; charset=utf-8");
      return cfg.indexNowKey;
    },
  );
}
