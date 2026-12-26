import {
  type AccessContext,
  adminCreateUser,
  adminDeleteUser,
  adminUnlockUser,
  adminUpdateUser,
  audit,
  listUsers,
} from "@paperboy/db";
import { ManagedUserRow, RoleGrantInSite, RoleName } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerUserRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------- users -------------------------------- */
  // Every-site Admins manage every user; a one-site Admin (siteuser.manage
  // without user.manage) only users' roles and sections in the active site —
  // the db layer draws that line. Their changes go in that site's audit log.
  const userAuditSite = (ctx: AccessContext) => (ctx.permissions.includes("user.manage") ? null : ctx.siteId);
  app.get(
    "/users",
    { preHandler: [requirePermission("siteuser.manage")], schema: { tags: ["manage"], response: { 200: z.array(ManagedUserRow) } } },
    async (req) => listUsers(app.db, accessCtxOf(req)),
  );
  app.post(
    "/users",
    { preHandler: [requireCsrf, requirePermission("siteuser.manage")], schema: { tags: ["manage"], body: z.object({ email: z.email(), name: z.string().min(1).max(120), password: z.string().min(10).max(200).optional().describe("Required for a new account. A site Admin leaves it out to add an existing account to the active site."), roles: z.array(RoleName), siteRoles: z.array(RoleGrantInSite).optional().describe("Roles in one site each (every-site Admins only)."), sections: z.array(z.string()).optional() }).refine((b) => b.roles.length + (b.siteRoles?.length ?? 0) > 0, { error: "Give the user at least one role (roles or siteRoles)" }), response: { 200: z.object({ id: z.string() }) } } },
    async (req) => {
      const id = await adminCreateUser(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: userAuditSite(accessCtxOf(req)), actorUserId: userOf(req).id, action: "user.create", ip: req.ip, detail: { email: req.body.email, roles: req.body.roles, siteRoles: req.body.siteRoles } });
      return { id };
    },
  );
  app.put(
    "/users/:id",
    { preHandler: [requireCsrf, requirePermission("siteuser.manage")], schema: { tags: ["manage"], params: z.object({ id: z.string() }), body: z.object({ name: z.string().min(1).max(120).optional(), email: z.email().max(200).optional(), roles: z.array(RoleName).optional(), siteRoles: z.array(RoleGrantInSite).optional().describe("Replaces the user's one-site roles (every-site Admins only)."), sections: z.array(z.string()).optional() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await adminUpdateUser(app.db, accessCtxOf(req), req.params.id, req.body);
      await audit(app.db, { siteId: userAuditSite(accessCtxOf(req)), actorUserId: userOf(req).id, action: "user.update", ip: req.ip, detail: { id: req.params.id, roles: req.body.roles, siteRoles: req.body.siteRoles, email: req.body.email } });
      return { ok: true };
    },
  );
  app.post(
    "/users/:id/unlock",
    { preHandler: [requireCsrf, requirePermission("user.manage")], schema: { tags: ["manage"], summary: "Lift a login lockout now", params: z.object({ id: z.string() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await adminUnlockUser(app.db, accessCtxOf(req), req.params.id);
      await audit(app.db, { siteId: null, actorUserId: userOf(req).id, action: "user.unlock", ip: req.ip, detail: { id: req.params.id } });
      return { ok: true };
    },
  );
  app.delete(
    "/users/:id",
    { preHandler: [requireCsrf, requirePermission("user.manage")], schema: { tags: ["manage"], params: z.object({ id: z.string() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await adminDeleteUser(app.db, accessCtxOf(req), req.params.id);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "user.delete", ip: req.ip, detail: { id: req.params.id } });
      return { ok: true };
    },
  );
}
