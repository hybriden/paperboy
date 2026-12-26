import { audit, createSite, deleteSite, listSites, removeAssetFiles, renameSite } from "@paperboy/db";
import { LocalePrefix, SiteOut, parseSeoFilesConfig } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerSiteRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* --------------------------------- sites ---------------------------------- */
  type SiteRowDb = Awaited<ReturnType<typeof listSites>>[number];
  const siteOut = (s: SiteRowDb): z.infer<typeof SiteOut> => ({
    ...s,
    createdAt: s.createdAt.toISOString(),
    localePrefix: LocalePrefix.catch("always").parse(s.localePrefix),
    seoFiles: parseSeoFilesConfig(s.seoFiles),
  });

  // List all sites + which one is active for this request (the site switcher).
  app.get(
    "/sites",
    { preHandler: [requirePermission("content.read")], schema: { tags: ["manage"], response: { 200: z.object({ sites: z.array(SiteOut), activeSiteId: z.string() }) } } },
    async (req) => {
      const sites = await listSites(app.db, accessCtxOf(req));
      return {
        sites: sites.map(siteOut),
        activeSiteId: accessCtxOf(req).siteId,
      };
    },
  );

  // Create a site (cross-site admin: user.manage).
  app.post(
    "/sites",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      schema: {
        tags: ["manage"],
        body: z.object({ slug: z.string().min(1).max(60), name: z.string().min(1).max(120), defaultLocale: z.string().min(2).max(35) }),
        response: { 200: SiteOut },
      },
    },
    async (req) => {
      const site = await createSite(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "site.create", ip: req.ip, detail: { id: site.id, slug: site.slug } });
      return siteOut(site);
    },
  );

  // Rename a site (name and/or slug). Targets the :id, not the active site.
  app.patch(
    "/sites/:id",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      schema: {
        tags: ["manage"],
        params: z.object({ id: z.string() }),
        body: z.object({ name: z.string().min(1).max(120).optional(), slug: z.string().min(1).max(60).optional() }),
        response: { 200: SiteOut },
      },
    },
    async (req) => {
      const site = await renameSite(app.db, accessCtxOf(req), req.params.id, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "site.rename", ip: req.ip, detail: { id: site.id, name: site.name, slug: site.slug } });
      return siteOut(site);
    },
  );

  // Delete a site and everything bound to it (content, media, keys, scopes,
  // webhooks with their delivery log, form submissions).
  // Irreversible — the caller must echo the site's slug as ?confirm=<slug>.
  app.delete(
    "/sites/:id",
    {
      preHandler: [requireCsrf, requirePermission("user.manage")],
      schema: {
        tags: ["manage"],
        params: z.object({ id: z.string() }),
        querystring: z.object({ confirm: z.string().optional() }),
        response: { 200: z.object({ ok: z.boolean(), contentItems: z.number(), assets: z.number(), deliveryKeys: z.number() }) },
      },
    },
    async (req) => {
      const r = await deleteSite(app.db, accessCtxOf(req), req.params.id, req.query.confirm);
      // Rows are gone; now the bytes, or every image of the deleted site stays
      // downloadable at its published URL. One unlink failure must not stop the
      // rest (nor the audit row) — it is logged with the path so it can be retried.
      for (const path of r.assetPaths) {
        await removeAssetFiles(app.uploadsDir, path).catch((err: unknown) => req.log.error({ err, path }, "site delete: asset unlink failed"));
      }
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "site.delete",
        ip: req.ip,
        detail: { id: r.site.id, slug: r.site.slug, name: r.site.name, contentItems: r.contentItems, assets: r.assets, deliveryKeys: r.deliveryKeys },
      });
      return { ok: true, contentItems: r.contentItems, assets: r.assets, deliveryKeys: r.deliveryKeys };
    },
  );
}
