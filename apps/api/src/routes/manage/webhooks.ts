import { audit, createWebhook, deleteWebhook, listWebhooks } from "@paperboy/db";
import { WebhookRow } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerWebhookRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------ webhooks ------------------------------ */
  app.get(
    "/webhooks",
    { preHandler: [requirePermission("webhook.manage")], schema: { tags: ["manage"], response: { 200: z.array(WebhookRow) } } },
    async (req) => listWebhooks(app.db, accessCtxOf(req)),
  );
  app.post(
    "/webhooks",
    { preHandler: [requireCsrf, requirePermission("webhook.manage")], schema: { tags: ["manage"], body: z.object({ name: z.string().min(1).max(120), url: z.string().max(2000), events: z.array(z.string()).optional() }), response: { 200: z.object({ id: z.number(), secret: z.string() }) } } },
    async (req) => {
      const r = await createWebhook(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "webhook.create", ip: req.ip, detail: { name: req.body.name, url: req.body.url } });
      return r;
    },
  );
  app.delete(
    "/webhooks/:id",
    { preHandler: [requireCsrf, requirePermission("webhook.manage")], schema: { tags: ["manage"], params: z.object({ id: z.coerce.number() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await deleteWebhook(app.db, accessCtxOf(req), req.params.id);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "webhook.delete", ip: req.ip, detail: { id: req.params.id } });
      return { ok: true };
    },
  );
}
