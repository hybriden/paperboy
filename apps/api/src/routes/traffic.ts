import { recordExperimentEvents, recordTraffic, verifyDeliveryKey } from "@paperboy/db";
import { EXPERIMENT_ARMS } from "@paperboy/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";

const TrafficBody = z.object({
  redirectHits: z.array(z.number().int().positive()).max(100).optional(),
  notFound: z.array(z.string().max(2000)).max(100).optional(),
  exposures: z.array(z.object({ experimentId: z.number().int().positive(), arm: z.enum(EXPERIMENT_ARMS) })).max(100).optional(),
  conversions: z.array(z.object({ experimentId: z.number().int().positive(), arm: z.enum(EXPERIMENT_ARMS), goal: z.string().max(80).optional() })).max(100).optional(),
});

function deliveryKeyOf(req: FastifyRequest): string {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  return typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : "";
}

export async function registerTrafficRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  app.post(
    "/traffic",
    {
      config: {
        cors: false,
        // Why: A frontend reports every visitor from a few addresses, so the limit counts per key and not per IP.
        rateLimit: { max: 600, timeWindow: "1 minute", keyGenerator: (req: FastifyRequest) => `traffic:${deliveryKeyOf(req).slice(0, 24)}` },
      },
      schema: {
        tags: ["delivery"],
        summary: "Report applied redirects and 404 paths (server-side, public key)",
        body: TrafficBody,
        response: {
          202: z.object({
            hits: z.number(),
            notFound: z.number(),
            experiments: z.object({ exposures: z.number(), conversions: z.number(), ignored: z.number() }),
          }),
          401: z.object({ error: z.string(), message: z.string() }),
          403: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const resolved = await verifyDeliveryKey(app.db, deliveryKeyOf(req));
      if (!resolved) return reply.code(401).send({ error: "unauthorized", message: "Invalid or missing API key" });
      if (resolved.type !== "public") {
        return reply.code(403).send({ error: "forbidden", message: "Report traffic with the PUBLIC delivery key — preview traffic is editors, not visitors." });
      }
      const counted = await recordTraffic(app.db, resolved.siteId, req.body);
      const experiments = await recordExperimentEvents(app.db, resolved.siteId, req.body);
      return reply.code(202).send({ ...counted, experiments });
    },
  );
}
