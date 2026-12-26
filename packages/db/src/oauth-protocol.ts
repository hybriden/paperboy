import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { trimTrailingSlashes } from "@paperboy/shared";
import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { oauthClient } from "./schema.js";

/**
 * OAuth 2.1 for the remote MCP server, as the MCP authorization spec lays it
 * out: authorization code + PKCE (S256 only), dynamic client registration
 * (RFC 7591), resource indicators (RFC 8707) and rotating refresh tokens.
 *
 * Paperboy's own part is the SITE: consent confines a connection to one site,
 * or (siteId null) every site, bounded by what the consenting user can see —
 * the same cap an mcp_token carries, so the MCP server enforces both through
 * one code path. The connection acts AS that user, with their roles and
 * section scopes, re-resolved on every request.
 */

export const OAUTH_ACCESS_TTL_S = 3600;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`; // 256-bit
/** Resource identifiers compare without a trailing slash (".../mcp" === ".../mcp/"). */
export const sameResource = (a: string, b: string) => trimTrailingSlashes(a) === trimTrailingSlashes(b);

/** An error in the RFC 6749 wire format (`error` + `error_description`). */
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

/** A confidential client must present its secret; a public one must not need to. */
export function assertClientAuthenticated(client: typeof oauthClient.$inferSelect, presented: string | undefined): void {
  if (!client.clientSecretHash) return;
  const got = Buffer.from(sha256(presented ?? ""));
  const want = Buffer.from(client.clientSecretHash);
  if (!presented || got.length !== want.length || !timingSafeEqual(got, want)) {
    throw new OAuthError("invalid_client", "Client authentication failed", 401);
  }
}
