import { AppError, audit } from "@paperboy/db";
import { mintPreviewToken } from "@paperboy/shared/preview-token";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requirePermission, userOf } from "../../security.js";

export function registerPreviewTokenRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ---------------------------- preview token ---------------------------- */
  /**
   * Mint a short-lived token for the in-editor preview iframe. Session-gated so the
   * long-lived PREVIEW_SECRET never reaches the browser bundle.
   *
   * `content.read` AND `siteWide`: the preview perspective it unlocks is KEY-scoped,
   * not section-scoped, so a section-scoped Author holding one could read every
   * draft in the site — the same escalation `needDelivery` blocks on the MCP side.
   *
   * Audited: a stateless bearer credential for all site drafts has no revocation,
   * so the audit row is the only trail an incident review would have.
   */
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
        // Self-teaching: name the variable and both places it has to be set.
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
