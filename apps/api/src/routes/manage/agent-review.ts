import { audit, getAgentReviewRequired, setAgentReviewRequired } from "@paperboy/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerAgentReviewRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ----------------------------- agent review --------------------------- */
  // Opt-in gate: agent (MCP) drafts must be human-approved before an AGENT may
  // publish them. Default off so existing agent pipelines keep working.
  app.get(
    "/site/agent-review",
    { preHandler: [requirePermission("user.manage")], schema: { tags: ["manage"], response: { 200: z.object({ required: z.boolean() }) } } },
    async () => ({ required: await getAgentReviewRequired(app.db) }),
  );
  app.post(
    "/site/agent-review",
    { preHandler: [requireCsrf, requirePermission("user.manage")], schema: { tags: ["manage"], body: z.object({ required: z.boolean() }), response: { 200: z.object({ required: z.boolean() }) } } },
    async (req) => {
      await setAgentReviewRequired(app.db, accessCtxOf(req), req.body.required);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "site.agent_review", ip: req.ip, detail: { required: req.body.required } });
      return { required: req.body.required };
    },
  );
}
