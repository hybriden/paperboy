import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mcpTokenState, verifyMcpToken, verifyOAuthAccessToken } from "@paperboy/db";
import { MCP_TOKEN, OAUTH_RESOURCE } from "./config.js";
import { type BootIdentity, db } from "./session.js";

function bearerOf(req: IncomingMessage): string | null {
  // \S+ can't overlap \s+, so a near-miss stays linear (CodeQL js/polynomial-redos).
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
  return m?.[1] ?? null;
}

/**
 * Authenticate one HTTP request → the user it acts as and the site cap of the
 * credential IT presented. Every request carries its own identity: an OAuth
 * access token, or an mcp_token row, acts as the user it was issued to — with
 * that user's roles and section scopes, re-resolved per request — so one server
 * serves many people without any of them borrowing another's reach.
 */
export type BearerCheck = { ok: false } | { ok: true; userId: string; siteId: string | null };
const DENIED: BearerCheck = { ok: false };

export async function bearerOk(req: IncomingMessage, boot: BootIdentity | null): Promise<BearerCheck> {
  const presented = bearerOf(req);
  if (!presented) return DENIED;

  if (OAUTH_RESOURCE && presented.startsWith("mcpa_")) {
    const grant = await verifyOAuthAccessToken(db, presented, OAUTH_RESOURCE);
    return grant ? { ok: true, userId: grant.userId, siteId: grant.siteId } : DENIED;
  }

  // The DATABASE IS CONSULTED FIRST, so revocation always wins: a compare against
  // the in-memory boot token before the lookup would keep a token revoked in
  // Settings → Agent access working until the container restarts.
  const found = await mcpTokenState(db, presented);
  if (found.state === "revoked") return DENIED;
  if (found.state === "active") {
    await verifyMcpToken(db, presented); // stamp last-used
    return { ok: true, userId: found.userId, siteId: found.siteId };
  }

  // Unknown to the database: an env-only MCP_TOKEN with no row. Legitimate (it is
  // how a bare `MCP_TOKEN=… docker compose up mcp` works), and rotated by
  // restarting with a new value rather than by revoking a row.
  if (MCP_TOKEN && boot) {
    const got = Buffer.from(presented);
    const want = Buffer.from(MCP_TOKEN);
    // An env-only token has no row, so it carries the boot token's cap.
    if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true, ...boot };
  }
  return DENIED;
}
