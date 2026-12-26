import {
  audit,
  createDeliveryKey,
  createMcpToken,
  listDeliveryKeys,
  listMcpTokens,
  renameDeliveryKey,
  revokeDeliveryKey,
  revokeMcpToken,
} from "@paperboy/db";
import { DeliveryKeyRow, McpTokenRow } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerKeyRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* --------------------------- delivery keys ---------------------------- */
  app.post(
    "/delivery-keys",
    { preHandler: [requireCsrf, requirePermission("deliverykey.manage")], schema: { tags: ["manage"], body: z.object({ name: z.string(), type: z.enum(["public", "preview"]) }), response: { 200: z.object({ key: z.string() }) } } },
    async (req) => {
      const r = await createDeliveryKey(app.db, accessCtxOf(req), req.body.name, req.body.type);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "deliverykey.create", ip: req.ip, detail: { type: req.body.type } });
      return r;
    },
  );

  app.get(
    "/delivery-keys",
    { preHandler: [requirePermission("deliverykey.manage")], schema: { tags: ["manage"], response: { 200: z.array(DeliveryKeyRow) } } },
    async (req) => listDeliveryKeys(app.db, accessCtxOf(req)),
  );
  app.put(
    "/delivery-keys/:id",
    { preHandler: [requireCsrf, requirePermission("deliverykey.manage")], schema: { tags: ["manage"], params: z.object({ id: z.coerce.number() }), body: z.object({ name: z.string().min(1).max(120) }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await renameDeliveryKey(app.db, accessCtxOf(req), req.params.id, req.body.name);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "deliverykey.rename", ip: req.ip, detail: { id: req.params.id, name: req.body.name } });
      return { ok: true };
    },
  );
  app.post(
    "/delivery-keys/:id/revoke",
    { preHandler: [requireCsrf, requirePermission("deliverykey.manage")], schema: { tags: ["manage"], params: z.object({ id: z.coerce.number() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await revokeDeliveryKey(app.db, accessCtxOf(req), req.params.id);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "deliverykey.revoke", ip: req.ip, detail: { id: req.params.id } });
      return { ok: true };
    },
  );

  /* ------------------------------ MCP tokens ----------------------------- */
  app.get(
    "/mcp-tokens",
    { preHandler: [requirePermission("user.manage")], schema: { tags: ["manage"], response: { 200: z.array(McpTokenRow) } } },
    async (req) => listMcpTokens(app.db, accessCtxOf(req)),
  );
  app.post(
    "/mcp-tokens",
    { preHandler: [requireCsrf, requirePermission("user.manage")], schema: { tags: ["manage"], body: z.object({ name: z.string().min(1).max(80), userId: z.string().optional(), allSites: z.boolean().optional() }), response: { 200: z.object({ token: z.string() }) } } },
    async (req) => {
      // A token is PERSONAL by default: it acts as whoever minted it. An explicit
      // userId provisions one for another account (a service user) — no extra gate,
      // because user.manage can already set that account's password and roles.
      //
      // And it is SITE-SCOPED by default, to the site it was minted in — the same
      // rule delivery keys follow. `allSites` is the deliberate opt-out for a
      // cross-site agent; createMcpToken reads undefined as "the active site".
      const input = {
        name: req.body.name,
        userId: req.body.userId ?? userOf(req).id,
        ...(req.body.allSites ? { siteId: null } : {}),
      };
      const r = await createMcpToken(app.db, accessCtxOf(req), input);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "mcptoken.create", ip: req.ip, detail: { name: input.name, userId: input.userId, siteId: req.body.allSites ? null : accessCtxOf(req).siteId } });
      return r;
    },
  );
  app.post(
    "/mcp-tokens/:id/revoke",
    { preHandler: [requireCsrf, requirePermission("user.manage")], schema: { tags: ["manage"], params: z.object({ id: z.coerce.number() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await revokeMcpToken(app.db, accessCtxOf(req), req.params.id);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "mcptoken.revoke", ip: req.ip, detail: { id: req.params.id } });
      return { ok: true };
    },
  );
}
