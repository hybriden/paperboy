import { createHmac, timingSafeEqual } from "node:crypto";

// Why: Never export this from the package index: it signs with PREVIEW_SECRET, which must not reach the browser bundle.

export const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000;

const hmac = (secret: string, message: string): string =>
  createHmac("sha256", secret).update(message).digest("hex");

export function signPreviewToken(secret: string, expiresAtMs: number): string {
  const exp = String(Math.floor(expiresAtMs));
  return `${exp}.${hmac(secret, exp)}`;
}

// Why: The proof is separate from the token, because changing the token format would break preview on every deployed frontend.
export function signSiteProof(secret: string, expiresAtMs: number, siteId: string): string {
  return `${siteId}.${hmac(secret, `site.${Math.floor(expiresAtMs)}.${siteId}`)}`;
}

export function mintPreviewToken(secret: string, now: number = Date.now(), siteId?: string): { token: string; expiresAt: number; site?: string } {
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS;
  return { token: signPreviewToken(secret, expiresAt), expiresAt, ...(siteId ? { site: signSiteProof(secret, expiresAt, siteId) } : {}) };
}

export function verifyPreviewToken(secret: string, token: string | null | undefined, now: number = Date.now()): boolean {
  if (!secret || !token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(exp) || !/^[0-9a-f]+$/.test(sig)) return false;

  const expected = Buffer.from(hmac(secret, exp));
  const got = Buffer.from(sig);
  if (expected.length !== got.length) return false;
  if (!timingSafeEqual(expected, got)) return false;

  return Number(exp) > now;
}
