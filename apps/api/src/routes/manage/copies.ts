import { audit, cloneContent, resolveDefaultLocale, restoreVersion } from "@paperboy/db";
import { ContentDetail } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";
import { DocParams, LocaleQuery } from "./params.js";

export function registerDuplicateAndRestoreRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------ duplicate ----------------------------- */
  app.post(
    "/content/:documentId/duplicate",
    { preHandler: [requireCsrf, requirePermission("content.create")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const created = await cloneContent(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.duplicate", documentId: created.documentId, ip: req.ip, detail: { from: req.params.documentId } });
      return created;
    },
  );

  /* -------------------------- version restore --------------------------- */
  app.post(
    "/content/:documentId/versions/:versionId/restore",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: z.object({ documentId: z.string(), versionId: z.coerce.number() }), querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await restoreVersion(app.db, accessCtxOf(req), req.params.documentId, locale, req.params.versionId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.version_restore", documentId: req.params.documentId, locale, ip: req.ip, detail: { versionId: req.params.versionId } });
      return r;
    },
  );
}
