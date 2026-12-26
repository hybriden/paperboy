import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { trimTrailingSlashes } from "@paperboy/shared";
import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { oauthClient } from "./schema.js";

export const OAUTH_ACCESS_TTL_S = 3600;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;
export const sameResource = (a: string, b: string) => trimTrailingSlashes(a) === trimTrailingSlashes(b);

export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export async function getClient(db: Database, clientId: string) {
  return (await db.select().from(oauthClient).where(eq(oauthClient.clientId, clientId)).limit(1))[0] ?? null;
}

export function assertClientAuthenticated(client: typeof oauthClient.$inferSelect, presented: string | undefined): void {
  if (!client.clientSecretHash) return;
  const got = Buffer.from(sha256(presented ?? ""));
  const want = Buffer.from(client.clientSecretHash);
  if (!presented || got.length !== want.length || !timingSafeEqual(got, want)) {
    throw new OAuthError("invalid_client", "Client authentication failed", 401);
  }
}
