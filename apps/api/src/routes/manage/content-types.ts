import {
  audit,
  contentTypeUsage,
  createContentType,
  deleteContentType,
  deliveryFlagDelta,
  getContentType,
  listContentTypes,
  updateContentType,
} from "@paperboy/db";
import { ContentTypeDef } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerContentTypeRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* --------------------------- content types ---------------------------- */
  app.get(
    "/content-types",
    { schema: { tags: ["manage"], response: { 200: z.array(ContentTypeDef) } } },
    async (req) => listContentTypes(app.db, accessCtxOf(req).siteId),
  );
  app.get(
    "/content-types/:name",
    { schema: { tags: ["manage"], params: z.object({ name: z.string() }), response: { 200: ContentTypeDef } } },
    async (req) => getContentType(app.db, req.params.name, accessCtxOf(req).siteId),
  );
  app.get(
    "/content-types-usage",
    {
      // Authenticated-only, deliberately: the admin's type panel shows these counts
      // to Editors, so gating on contenttype.manage (Admin-only) would break a
      // legitimate caller.
      // Counts span every site (types are shared) and the walk runs in Postgres
      // over current rows only; the rate limit bounds how often one caller can
      // trigger it.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: {
        tags: ["manage"],
        response: { 200: z.record(z.string(), z.object({ items: z.number(), inlineIn: z.number() })) },
      },
    },
    async (req) => {
      // Counts span every site (types are shared), but only for the types this
      // site can see: another site's own type names stay in that site (#159).
      const [usage, visible] = await Promise.all([contentTypeUsage(app.db), listContentTypes(app.db, accessCtxOf(req).siteId)]);
      return Object.fromEntries(
        visible.flatMap((t) => {
          const counts = usage[t.name];
          return counts ? [[t.name, counts]] : [];
        }),
      );
    },
  );
  app.post(
    "/content-types",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], body: ContentTypeDef, response: { 200: ContentTypeDef } } },
    async (req) => {
      const created = await createContentType(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "contenttype.create", ip: req.ip, detail: { name: created.name, kind: created.kind, fields: created.fields.length } });
      return created;
    },
  );
  app.put(
    "/content-types/:name",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: z.object({ name: z.string() }), body: ContentTypeDef, response: { 200: ContentTypeDef } } },
    async (req) => {
      const { next, prev } = await updateContentType(app.db, accessCtxOf(req), req.params.name, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "contenttype.update", ip: req.ip, detail: { name: next.name, deliveryDelta: deliveryFlagDelta(prev, next) } });
      return next;
    },
  );
  app.delete(
    "/content-types/:name",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: z.object({ name: z.string() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await deleteContentType(app.db, accessCtxOf(req), req.params.name);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "contenttype.delete", ip: req.ip, detail: { name: req.params.name } });
      return { ok: true };
    },
  );
}
