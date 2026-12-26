import { audit, getSiteConfig, setPreviewBaseUrl, setSiteFilesConfig, setStartPage } from "@paperboy/db";
import { LocalePrefix } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerSiteConfigRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------ site config --------------------------- */
  app.get(
    "/site",
    { preHandler: [requirePermission("content.read")], schema: { tags: ["manage"], response: { 200: z.object({ startPageId: z.string().nullable(), previewBaseUrl: z.string() }) } } },
    async (req) => getSiteConfig(app.db, accessCtxOf(req)),
  );
  app.post(
    "/site/start-page",
    { preHandler: [requireCsrf, requirePermission("content.publish")], schema: { tags: ["manage"], body: z.object({ documentId: z.string().nullable() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await setStartPage(app.db, accessCtxOf(req), req.body.documentId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "site.start_page", documentId: req.body.documentId, ip: req.ip });
      return { ok: true };
    },
  );
  app.post(
    "/site/preview-url",
    { preHandler: [requireCsrf, requirePermission("site.manage")], schema: { tags: ["manage"], body: z.object({ url: z.string().max(2000) }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await setPreviewBaseUrl(app.db, accessCtxOf(req), req.body.url);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "site.preview_url", ip: req.ip });
      return { ok: true };
    },
  );

  // Public-files config (robots/sitemap/llms/security.txt) for the ACTIVE site.
  // Per field: undefined = unchanged, null/"" = clear. The generated files are
  // served by the delivery API and proxied by the frontend — see /delivery/*.txt.
  app.post(
    "/site/public-files",
    {
      preHandler: [requireCsrf, requirePermission("site.manage")],
      schema: {
        tags: ["manage"],
        body: z.object({
          canonicalBaseUrl: z.string().max(400).nullable().optional(),
          localePrefix: LocalePrefix.optional(),
          robotsExtra: z.string().max(4000).nullable().optional(),
          llmsSummary: z.string().max(2000).nullable().optional(),
          llmsOverride: z.string().max(20000).nullable().optional(),
          securityContact: z.string().max(300).nullable().optional(),
          securityPolicyUrl: z.string().max(300).nullable().optional(),
          securityLanguages: z.string().max(100).nullable().optional(),
          // true mints the site's IndexNow key (kept if one exists), false removes it.
          indexNow: z.boolean().optional(),
        }),
        response: { 200: z.object({ ok: z.boolean() }) },
      },
    },
    async (req) => {
      await setSiteFilesConfig(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "site.public_files",
        ip: req.ip,
        detail: { fields: Object.entries(req.body).flatMap(([field, value]) => (value === undefined ? [] : [field])) },
      });
      return { ok: true };
    },
  );
}
