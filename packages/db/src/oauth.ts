import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, lte, notExists, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { isStringArray, oneOf } from "./narrow.js";
import { getClient, OAuthError, sameResource, secret, sha256 } from "./oauth-protocol.js";
import { oauthClient, oauthCode, oauthGrant, site, userRole, users, userScope } from "./schema.js";
import type { AccessContext } from "./scope.js";

const CODE_TTL_MS = 10 * 60_000;

/* ------------------------------- clients -------------------------------- */

const BLOCKED_SCHEMES = new Set(["javascript", "data", "file", "vbscript", "blob", "about"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A redirect URI we will send authorization codes to: https, http only on the
 * loopback interface (native clients listening locally), or a private-use
 * scheme (e.g. `cursor://`). Never a fragment — the code would leak into it.
 */
function assertRedirectUri(uri: string): void {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new OAuthError("invalid_redirect_uri", `"${uri}" is not an absolute URI`);
  }
  if (url.hash) throw new OAuthError("invalid_redirect_uri", `"${uri}" must not contain a fragment`);
  if (url.protocol === "https:") return;
  if (url.protocol === "http:") {
    if (LOOPBACK.has(url.hostname)) return;
    throw new OAuthError("invalid_redirect_uri", `"${uri}" uses http:// — only loopback addresses (localhost, 127.0.0.1) may; use https`);
  }
  if (BLOCKED_SCHEMES.has(url.protocol.replace(/:$/, ""))) throw new OAuthError("invalid_redirect_uri", `"${uri}" uses a scheme that can't be a redirect target`);
}

const TOKEN_ENDPOINT_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;
export type TokenEndpointAuthMethod = (typeof TOKEN_ENDPOINT_AUTH_METHODS)[number];

export async function registerOAuthClient(
  db: Database,
  input: { clientName?: string; redirectUris: unknown; tokenEndpointAuthMethod?: string },
): Promise<{ clientId: string; clientName: string; redirectUris: string[]; tokenEndpointAuthMethod: TokenEndpointAuthMethod; clientSecret?: string }> {
  const uris = input.redirectUris;
  if (!isStringArray(uris) || uris.length === 0 || uris.length > 10 || uris.some((u) => u.length > 2000)) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a list of 1–10 URIs");
  }
  for (const uri of uris) assertRedirectUri(uri);
  const method = oneOf(TOKEN_ENDPOINT_AUTH_METHODS, input.tokenEndpointAuthMethod ?? "none");
  if (!method) {
    throw new OAuthError("invalid_client_metadata", `token_endpoint_auth_method "${input.tokenEndpointAuthMethod}" is not supported (use none, client_secret_post or client_secret_basic)`);
  }
  const clientName = (input.clientName ?? "").trim().slice(0, 200) || "MCP client";
  const clientId = `mcpc_${randomBytes(16).toString("base64url")}`;
  const clientSecret = method === "none" ? undefined : secret("mcps_");
  await db.insert(oauthClient).values({
    clientId,
    clientName,
    redirectUris: uris,
    clientSecretHash: clientSecret ? sha256(clientSecret) : null,
  });
  return { clientId, clientName, redirectUris: uris, tokenEndpointAuthMethod: method, clientSecret };
}

/* ------------------------------- consent -------------------------------- */

/**
 * The sites a user may connect an MCP client to, and whether "every site" is
 * on offer. Only a site-wide reader (Admin, Editor, Viewer) held in EVERY site
 * may pick "every site" — it also reaches sites added later. Everyone else is
 * offered the sites they hold a one-site role or a section in.
 */
export async function sitesForConsent(
  db: Database,
  userId: string,
): Promise<{ sites: Array<{ id: string; slug: string; name: string }>; allSitesAllowed: boolean }> {
  const all = await db.select({ id: site.id, slug: site.slug, name: site.name }).from(site).orderBy(site.createdAt, site.slug);
  const roles = await db.select().from(userRole).where(eq(userRole.userId, userId));
  if (roles.some((r) => r.siteId === null && r.role !== "Author")) return { sites: all, allSitesAllowed: true };
  const scoped = new Set((await db.select({ siteId: userScope.siteId }).from(userScope).where(eq(userScope.userId, userId))).map((r) => r.siteId));
  for (const r of roles) if (r.siteId) scoped.add(r.siteId);
  return { sites: all.filter((s) => scoped.has(s.id)), allSitesAllowed: false };
}

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  resource?: string;
  scope?: string;
}

/**
 * Validate an authorization request. Errors about the client or its redirect
 * URI are shown to the user and NEVER redirected (the redirect target is not
 * trusted yet); anything else is reported back to the client's redirect URI.
 */
export async function validateAuthorizeRequest(
  db: Database,
  params: AuthorizeParams,
  expectedResource: string,
): Promise<{ clientId: string; clientName: string; redirectUri: string; resource: string; redirectError?: { error: string; description: string } }> {
  const client = params.client_id ? await getClient(db, params.client_id) : null;
  if (!client) throw new OAuthError("invalid_client", "Unknown client_id — the application must register first");
  const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    throw new OAuthError("invalid_request", "redirect_uri does not match any URI this client registered");
  }
  const base = { clientId: client.clientId, clientName: client.clientName, redirectUri, resource: params.resource ?? expectedResource };
  if (params.response_type !== "code") {
    return { ...base, redirectError: { error: "unsupported_response_type", description: "Only response_type=code is supported" } };
  }
  if (!params.code_challenge || params.code_challenge_method !== "S256") {
    return { ...base, redirectError: { error: "invalid_request", description: "PKCE is required: send code_challenge with code_challenge_method=S256" } };
  }
  if (params.resource && !sameResource(params.resource, expectedResource)) {
    return { ...base, redirectError: { error: "invalid_target", description: `This server only issues tokens for ${expectedResource}` } };
  }
  return base;
}

/**
 * Record the user's consent and mint a one-time authorization code. The site
 * choice is checked against what the user can see HERE, on the server — the
 * picker only offers the allowed ones, but a forged request must not widen it.
 */
export async function createAuthorizationCode(
  db: Database,
  input: { clientId: string; userId: string; siteId: string | null; redirectUri: string; codeChallenge: string; resource: string },
): Promise<string> {
  const { sites, allSitesAllowed } = await sitesForConsent(db, input.userId);
  if (input.siteId === null ? !allSitesAllowed : !sites.some((s) => s.id === input.siteId)) {
    throw Errors.forbidden(
      input.siteId === null
        ? "You can only connect to the sites you have access to — pick one of them instead of every site"
        : "You don't have access to that site",
    );
  }
  const code = secret("mcpz_");
  await db.insert(oauthCode).values({
    codeHash: sha256(code),
    clientId: input.clientId,
    userId: input.userId,
    siteId: input.siteId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    resource: input.resource,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

/* ------------------------- connected apps (admin) ------------------------ */

/** The caller's own connections — or everyone's, for a user manager. */
export async function listOAuthGrants(db: Database, ctx: AccessContext) {
  const everyone = ctx.permissions.includes("user.manage");
  const rows = await db
    .select({
      id: oauthGrant.id,
      clientName: oauthClient.clientName,
      userId: oauthGrant.userId,
      email: users.email,
      siteId: oauthGrant.siteId,
      createdAt: oauthGrant.createdAt,
      lastUsedAt: oauthGrant.lastUsedAt,
      revokedAt: oauthGrant.revokedAt,
    })
    .from(oauthGrant)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthGrant.clientId))
    .innerJoin(users, eq(users.id, oauthGrant.userId))
    .where(everyone ? undefined : eq(oauthGrant.userId, ctx.userId))
    .orderBy(desc(oauthGrant.id));
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
  }));
}

/**
 * Delete clients that registered (anyone may: RFC 7591 is open) and never got
 * a grant in 30 days, once even their codes are gone. Without it oauth_client
 * only grows. Not sooner: a client keeps its client_id, and a user who comes
 * back days later to finish connecting must still find it known.
 * Swept hourly with the other retention jobs.
 */
export async function runOAuthClientRetention(db: Database, now: Date = new Date()): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  const res = await db
    .delete(oauthClient)
    .where(
      and(
        lte(oauthClient.createdAt, cutoff),
        notExists(db.select({ one: sql`1` }).from(oauthGrant).where(eq(oauthGrant.clientId, oauthClient.clientId))),
        notExists(db.select({ one: sql`1` }).from(oauthCode).where(and(eq(oauthCode.clientId, oauthClient.clientId), gt(oauthCode.expiresAt, now)))),
      ),
    )
    .returning({ clientId: oauthClient.clientId });
  return { deleted: res.length };
}

export { OAUTH_ACCESS_TTL_S, OAuthError } from "./oauth-protocol.js";
export {
  exchangeAuthorizationCode,
  refreshOAuthToken,
  revokeOAuthGrant,
  revokeOAuthToken,
  verifyOAuthAccessToken,
  type TokenResponse,
} from "./oauth-grants.access.js";
