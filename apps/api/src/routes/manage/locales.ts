import { audit, createLocale, deleteLocale, listAllLocales, listLocales, updateLocale } from "@paperboy/db";
import { Locale } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerLocaleRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------ locales ------------------------------- */
  app.get(
    "/locales",
    { schema: { tags: ["manage"], response: { 200: z.array(Locale) } } },
    async () => {
      const rows = await listLocales(app.db);
      return rows.map((r) => ({
        code: r.code,
        displayName: r.displayName,
        isDefault: r.isDefault,
        enabled: r.enabled,
        fallbackLocaleCode: r.fallbackLocaleCode,
      }));
    },
  );
  app.get(
    "/locales/all",
    { preHandler: [requirePermission("contenttype.manage")], schema: { tags: ["manage"], response: { 200: z.array(Locale) } } },
    async (req) => {
      const rows = await listAllLocales(app.db, accessCtxOf(req));
      return rows.map((r) => ({
        code: r.code,
        displayName: r.displayName,
        isDefault: r.isDefault,
        enabled: r.enabled,
        fallbackLocaleCode: r.fallbackLocaleCode,
      }));
    },
  );
  app.post(
    "/locales",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], body: z.object({ code: z.string().min(2).max(35), displayName: z.string().min(1).max(120), fallbackLocaleCode: z.string().nullable().optional() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await createLocale(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "locale.create", ip: req.ip, detail: { code: req.body.code } });
      return { ok: true };
    },
  );
  app.patch(
    "/locales/:code",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: z.object({ code: z.string() }), body: z.object({ displayName: z.string().min(1).max(120).optional(), fallbackLocaleCode: z.string().nullable().optional(), enabled: z.boolean().optional(), isDefault: z.literal(true).optional() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await updateLocale(app.db, accessCtxOf(req), req.params.code, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "locale.update", ip: req.ip, detail: { code: req.params.code, ...req.body } });
      return { ok: true };
    },
  );
  app.delete(
    "/locales/:code",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: z.object({ code: z.string() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await deleteLocale(app.db, accessCtxOf(req), req.params.code);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "locale.delete", ip: req.ip, detail: { code: req.params.code } });
      return { ok: true };
    },
  );
}
