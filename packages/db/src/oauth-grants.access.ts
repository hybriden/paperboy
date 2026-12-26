import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { must } from "./narrow.js";
import { assertClientAuthenticated, getClient, OAUTH_ACCESS_TTL_S, OAuthError, sameResource, secret, sha256 } from "./oauth-protocol.js";
import { oauthCode, oauthGrant } from "./schema.js";
import type { AccessContext } from "./scope.js";

/* -------------------------------- tokens -------------------------------- */

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const fresh = () => {
  const access = secret("mcpa_");
  const refresh = secret("mcpr_");
  return {
    access,
    refresh,
    columns: {
      accessTokenHash: sha256(access),
      refreshTokenHash: sha256(refresh),
      accessExpiresAt: new Date(Date.now() + OAUTH_ACCESS_TTL_S * 1000),
    },
  };
};
const tokenResponse = (t: { access: string; refresh: string }): TokenResponse => ({
  access_token: t.access,
  token_type: "Bearer",
  expires_in: OAUTH_ACCESS_TTL_S,
  refresh_token: t.refresh,
  scope: "mcp",
});

const pkceMatches = (verifier: string, challenge: string): boolean => {
  const got = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
};

export async function exchangeAuthorizationCode(
  db: Database,
  input: { code?: string; codeVerifier?: string; clientId?: string; clientSecret?: string; redirectUri?: string; resource?: string },
  expectedResource: string,
): Promise<TokenResponse> {
  const { code, codeVerifier } = input;
  if (!code || !codeVerifier || !input.clientId) {
    throw new OAuthError("invalid_request", "code, code_verifier and client_id are required");
  }
  if (input.resource && !sameResource(input.resource, expectedResource)) {
    throw new OAuthError("invalid_target", `This server only issues tokens for ${expectedResource}`);
  }
  const client = await getClient(db, input.clientId);
  if (!client) throw new OAuthError("invalid_client", "Unknown client", 401);
  assertClientAuthenticated(client, input.clientSecret);

  const outcome = await db.transaction(async (tx) => {
    const row = (await tx.select().from(oauthCode).where(eq(oauthCode.codeHash, sha256(code))).for("update").limit(1))[0];
    if (!row || row.clientId !== input.clientId) return { error: "The authorization code is invalid" };
    if (row.usedAt) {
      // A replayed code: whoever holds it now may have stolen it. Revoke what the
      // first exchange issued (RFC 6749 §4.1.2).
      if (row.grantId) await tx.update(oauthGrant).set({ revokedAt: new Date() }).where(eq(oauthGrant.id, row.grantId));
      return { error: "The authorization code was already used" };
    }
    if (row.expiresAt <= new Date()) return { error: "The authorization code has expired" };
    if (input.redirectUri !== undefined && input.redirectUri !== row.redirectUri) return { error: "redirect_uri does not match the authorization request" };
    if (!pkceMatches(codeVerifier, row.codeChallenge)) return { error: "code_verifier does not match the code_challenge" };
    const t = fresh();
    const [grant] = await tx
      .insert(oauthGrant)
      .values({ clientId: row.clientId, userId: row.userId, siteId: row.siteId, resource: row.resource, ...t.columns })
      .returning({ id: oauthGrant.id });
    await tx.update(oauthCode).set({ usedAt: new Date(), grantId: must(grant, "the new OAuth grant").id }).where(eq(oauthCode.codeHash, row.codeHash));
    return { tokens: tokenResponse(t) };
  });
  if (!outcome.tokens) throw new OAuthError("invalid_grant", outcome.error);
  return outcome.tokens;
}

/** Rotate a grant's tokens. The presented refresh token is spent either way. */
export async function refreshOAuthToken(
  db: Database,
  input: { refreshToken?: string; clientId?: string; clientSecret?: string; resource?: string },
  expectedResource: string,
): Promise<TokenResponse> {
  if (!input.refreshToken) throw new OAuthError("invalid_request", "refresh_token is required");
  if (input.resource && !sameResource(input.resource, expectedResource)) {
    throw new OAuthError("invalid_target", `This server only issues tokens for ${expectedResource}`);
  }
  const grant = (await db.select().from(oauthGrant).where(eq(oauthGrant.refreshTokenHash, sha256(input.refreshToken))).limit(1))[0];
  if (!grant || grant.revokedAt) throw new OAuthError("invalid_grant", "The refresh token is invalid or revoked");
  if (input.clientId && input.clientId !== grant.clientId) throw new OAuthError("invalid_grant", "The refresh token was issued to another client");
  const client = await getClient(db, grant.clientId);
  if (!client) throw new OAuthError("invalid_grant", "The client no longer exists");
  assertClientAuthenticated(client, input.clientSecret);
  const t = fresh();
  // Matching on the OLD hash makes rotation atomic: two concurrent refreshes with
  // the same token can't both succeed.
  const rotated = await db
    .update(oauthGrant)
    .set(t.columns)
    .where(and(eq(oauthGrant.id, grant.id), eq(oauthGrant.refreshTokenHash, sha256(input.refreshToken)), isNull(oauthGrant.revokedAt)))
    .returning({ id: oauthGrant.id });
  if (!rotated[0]) throw new OAuthError("invalid_grant", "The refresh token was already used");
  return tokenResponse(t);
}

export async function revokeUserGrants(db: Database, userId: string): Promise<void> {
  await db.update(oauthGrant).set({ revokedAt: new Date() }).where(and(eq(oauthGrant.userId, userId), isNull(oauthGrant.revokedAt)));
}

/** RFC 7009: revoke by access or refresh token. Unknown tokens are not an error. */
export async function revokeOAuthToken(db: Database, token: string): Promise<void> {
  const h = sha256(token);
  await db
    .update(oauthGrant)
    .set({ revokedAt: new Date() })
    .where(and(or(eq(oauthGrant.accessTokenHash, h), eq(oauthGrant.refreshTokenHash, h)), isNull(oauthGrant.revokedAt)));
}

/**
 * Authenticate an OAuth access token presented to the MCP server → the user it
 * acts as and the site it is confined to (null = every site), or null. Shaped
 * like verifyMcpToken so the MCP handles both credentials the same way.
 */
export async function verifyOAuthAccessToken(
  db: Database,
  token: string,
  resource: string,
): Promise<{ userId: string; siteId: string | null; grantId: number } | null> {
  if (!token.startsWith("mcpa_")) return null;
  const grant = (
    await db
      .select()
      .from(oauthGrant)
      .where(and(eq(oauthGrant.accessTokenHash, sha256(token)), isNull(oauthGrant.revokedAt), gt(oauthGrant.accessExpiresAt, new Date())))
      .limit(1)
  )[0];
  if (!grant || !sameResource(grant.resource, resource)) return null;
  await db.update(oauthGrant).set({ lastUsedAt: new Date() }).where(eq(oauthGrant.id, grant.id));
  return { userId: grant.userId, siteId: grant.siteId, grantId: grant.id };
}

/** Revoke a connection — your own, or anyone's with user.manage. Immediate. */
export async function revokeOAuthGrant(db: Database, ctx: AccessContext, id: number): Promise<void> {
  const everyone = ctx.permissions.includes("user.manage");
  const updated = await db
    .update(oauthGrant)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthGrant.id, id), everyone ? undefined : eq(oauthGrant.userId, ctx.userId)))
    .returning({ id: oauthGrant.id });
  if (!updated[0]) throw Errors.notFound("Connection");
}
