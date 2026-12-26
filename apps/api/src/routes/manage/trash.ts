import { audit, emptyTrash, listTrash, restoreContent, softDelete } from "@paperboy/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";
import { DocParams } from "./params.js";

export function registerTrashRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* -------------------------------- trash ------------------------------- */
  app.get(
    "/content/trash",
    { preHandler: [requirePermission("content.read")], schema: { tags: ["manage"], response: { 200: z.array(z.object({ documentId: z.string(), type: z.string(), kind: z.string(), name: z.string(), deletedAt: z.string() })) } } },
    async (req) => listTrash(app.db, accessCtxOf(req)),
  );
  app.post(
    "/content/trash/empty",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], response: { 200: z.object({ ok: z.boolean(), purged: z.number() }) } } },
    async (req) => {
      const r = await emptyTrash(app.db, accessCtxOf(req));
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.trash.empty", ip: req.ip, detail: r });
      return { ok: true, ...r };
    },
  );
  app.delete(
    "/content/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], params: DocParams, response: { 200: z.object({ ok: z.boolean(), trashed: z.number() }) } } },
    async (req) => {
      const r = await softDelete(app.db, accessCtxOf(req), req.params.documentId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.trash", documentId: req.params.documentId, ip: req.ip, detail: r });
      return { ok: true, ...r };
    },
  );
  app.post(
    "/content/:documentId/restore",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], params: DocParams, response: { 200: z.object({ ok: z.boolean(), restored: z.number() }) } } },
    async (req) => {
      const r = await restoreContent(app.db, accessCtxOf(req), req.params.documentId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.restore", documentId: req.params.documentId, ip: req.ip, detail: r });
      return { ok: true, ...r };
    },
  );
}
