import { AppError, audit } from "@paperboy/db";
import { mintPreviewToken } from "@paperboy/shared/preview-token";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requirePermission, userOf } from "../../security.js";

export function registerPreviewTokenRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  // Why: A preview token opens every draft in the site, so a section-scoped user must not get one, and the audit row is its only trail.
  app.get(
    "/preview-token",
    {
      preHandler: requirePermission("content.read"),
      schema: {
        tags: ["manage"],
        response: { 200: z.object({ token: z.string(), expiresAt: z.number(), site: z.string().optional().describe("Proof of the active site for the same expiry; frontends on a multi-site instance check it as ?pbs= (verifySitePreviewToken).") }) },
      },
    },
    async (req) => {
      if (!accessCtxOf(req).readSiteWide) {
        throw new AppError(
          403,
          "forbidden",
          "Live preview needs a token that grants draft access across the whole site, and your account is limited to specific sections — so it isn't available for your role. You can still edit and publish normally; ask an administrator if you need preview.",
        );
      }
      const secret = app.previewSecret;
      if (!secret) {
        throw new AppError(
          503,
          "unavailable",
          "In-editor preview is not configured: set PREVIEW_SECRET (min 16 chars) on BOTH the api and the frontend — the api signs preview tokens with it and the frontend verifies them. scripts/setup.sh generates one.",
        );
      }
      const minted = mintPreviewToken(secret, Date.now(), accessCtxOf(req).siteId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "preview.token_minted", ip: req.ip });
      return minted;
    },
  );
}
