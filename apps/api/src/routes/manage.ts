import type { FastifyInstance } from "fastify";
import { requireAuth } from "../security.js";
import { registerAgentReviewRoutes } from "./manage/agent-review.js";
import { registerAiSettingsRoutes } from "./manage/ai-settings.js";
import { registerAssetRoutes } from "./manage/assets.js";
import { registerAuditRoutes } from "./manage/audit.js";
import { registerContentRoutes } from "./manage/content.js";
import { registerContentTypeRoutes } from "./manage/content-types.js";
import { registerDuplicateAndRestoreRoutes } from "./manage/copies.js";
import { registerDashboardRoutes } from "./manage/dashboard.js";
import { registerFormSubmissionRoutes } from "./manage/forms.js";
import { registerKeyRoutes } from "./manage/keys.js";
import { registerLocaleRoutes } from "./manage/locales.js";
import { registerMailSettingsRoutes } from "./manage/mail-settings.js";
import { registerPreviewTokenRoutes } from "./manage/preview-token.js";
import { registerSiteConfigRoutes } from "./manage/site-config.js";
import { registerSiteRoutes } from "./manage/sites.js";
import { registerStockRoutes } from "./manage/stock.js";
import { registerTrashRoutes } from "./manage/trash.js";
import { registerTypeTemplateRoutes } from "./manage/type-templates.js";
import { registerUserRoutes } from "./manage/users.js";
import { registerSearchAndVersionRoutes } from "./manage/versions.js";
import { registerWebhookRoutes } from "./manage/webhooks.js";

export async function registerManageRoutes(app: FastifyInstance): Promise<void> {
  // Everything under /manage requires authentication.
  app.addHook("preHandler", requireAuth);

  registerContentTypeRoutes(app);
  registerTypeTemplateRoutes(app);
  registerLocaleRoutes(app);
  registerContentRoutes(app);
  registerAssetRoutes(app);
  registerSearchAndVersionRoutes(app);
  registerKeyRoutes(app);
  registerTrashRoutes(app);
  registerPreviewTokenRoutes(app);
  registerDuplicateAndRestoreRoutes(app);
  registerSiteConfigRoutes(app);
  registerAiSettingsRoutes(app);
  registerMailSettingsRoutes(app);
  registerAgentReviewRoutes(app);
  registerStockRoutes(app);
  registerWebhookRoutes(app);
  registerFormSubmissionRoutes(app);
  registerAuditRoutes(app);
  registerUserRoutes(app);
  registerDashboardRoutes(app);
  registerSiteRoutes(app);
}
