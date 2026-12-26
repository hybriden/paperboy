import { getDashboard } from "@paperboy/db";
// Response shapes shared with the admin (manage-api.ts), so the two can't drift.
import { DashboardOut } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { accessCtxOf, requirePermission } from "../../security.js";

export function registerDashboardRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------- dashboard -------------------------------- */
  // "What needs my attention" in one round-trip: WIP drafts, the scheduled
  // publish queue, translation coverage and housekeeping counts. Same partition
  // and scoping as the tree; webhook health only for webhook.manage holders.
  app.get(
    "/dashboard",
    { preHandler: [requirePermission("content.read")], schema: { tags: ["manage"], response: { 200: DashboardOut } } },
    async (req) => getDashboard(app.db, accessCtxOf(req)),
  );
}
