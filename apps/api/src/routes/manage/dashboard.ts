import { getDashboard } from "@paperboy/db";
import { DashboardOut } from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { accessCtxOf, requirePermission } from "../../security.js";

export function registerDashboardRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/dashboard",
    { preHandler: [requirePermission("content.read")], schema: { tags: ["manage"], response: { 200: DashboardOut } } },
    async (req) => getDashboard(app.db, accessCtxOf(req)),
  );
}
