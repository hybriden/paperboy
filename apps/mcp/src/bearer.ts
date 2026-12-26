import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mcpTokenState, verifyMcpToken, verifyOAuthAccessToken } from "@paperboy/db";
import { MCP_TOKEN, OAUTH_RESOURCE } from "./config.js";
import { type BootIdentity, db } from "./session.js";

function bearerOf(req: IncomingMessage): string | null {
  // Why: Letting the two groups overlap on whitespace makes the regex backtrack on a near miss.
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
  return m?.[1] ?? null;
}

export type BearerCheck = { ok: false } | { ok: true; userId: string; siteId: string | null };
const DENIED: BearerCheck = { ok: false };

export async function bearerOk(req: IncomingMessage, boot: BootIdentity | null): Promise<BearerCheck> {
  const presented = bearerOf(req);
  if (!presented) return DENIED;

  if (OAUTH_RESOURCE && presented.startsWith("mcpa_")) {
    const grant = await verifyOAuthAccessToken(db, presented, OAUTH_RESOURCE);
    return grant ? { ok: true, userId: grant.userId, siteId: grant.siteId } : DENIED;
  }

  // Why: Checking the boot token before the database would keep a revoked token working until the process restarts.
  const found = await mcpTokenState(db, presented);
  if (found.state === "revoked") return DENIED;
  if (found.state === "active") {
    await verifyMcpToken(db, presented);
    return { ok: true, userId: found.userId, siteId: found.siteId };
  }

  if (MCP_TOKEN && boot) {
    const got = Buffer.from(presented);
    const want = Buffer.from(MCP_TOKEN);
    if (got.length === want.length && timingSafeEqual(got, want)) return { ok: true, ...boot };
  }
  return DENIED;
}
