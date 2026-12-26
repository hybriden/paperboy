import type { AccessContext, AiEnv, Database, MailEnvConfig, Perspective } from "@paperboy/db";
import type { SessionUser } from "@paperboy/shared";

declare module "fastify" {
  interface FastifyInstance {
    db: Database;
    cookieName: string;
    cookieSecure: boolean;
    corsOrigin: string;
    sessionSecret: string;
    loginRateMax: number;
    deliveryRateMax: number;
    uploadsDir: string;
    previewSecret?: string;
    aiEnv: AiEnv;
    stockConfig: { unsplashKey?: string };
    formConfig: { turnstileSecret?: string; submitRateMax: number; retentionDays: number };
    mailEnv: MailEnvConfig;
  }
  interface FastifyRequest {
    user: SessionUser | null;
    accessCtx: AccessContext | null;
    sessionToken: string | null;
    sessionCsrf: string | null;
    perspective: Perspective | null;
    deliverySiteId: string | null;
  }
}
