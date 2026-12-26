import { isRecord } from "./narrow.js";

// Why: The frontend rejects an expired token and renders without the bridge, so a token close to expiry counts as dead.
export const PREVIEW_TOKEN_SKEW_MS = 60_000;

export function previewTokenUsable(
  expiresAt: number | null | undefined,
  now: number = Date.now(),
  skewMs: number = PREVIEW_TOKEN_SKEW_MS,
): boolean {
  return typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt - skewMs > now;
}

export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

// Why: A sandboxed frame reports the string "null" as its origin, which must never match a missing preview URL.
export function isPreviewOrigin(eventOrigin: string | null | undefined, previewUrl: string | null | undefined): boolean {
  if (!eventOrigin || eventOrigin === "null") return false;
  const expected = originOf(previewUrl);
  if (!expected) return false;
  return eventOrigin === expected;
}

// Why: A guessed host would receive the live preview token and be trusted for writes, so an unknown origin stays null.
export function previewOrigin(site: { previewBaseUrl: string } | undefined): string | null {
  return originOf(site?.previewBaseUrl);
}

export interface InboundMessage {
  origin: string | null | undefined;
  source: unknown;
}

// Why: The origin is the customer's public site, where an XSS could post from it, so only the iframe's window proves the sender.
export function isFromPreviewFrame(e: InboundMessage, previewUrl: string | null | undefined, frameWindow: Window | null | undefined): boolean {
  if (!frameWindow || e.source !== frameWindow) return false;
  return isPreviewOrigin(e.origin, previewUrl);
}

// Why: Older bridges never send preview-ready, so any valid message counts as proof of life; this must not guard writes.
export function isPreviewActivity(e: InboundMessage, previewUrl: string | null | undefined, frameWindow: Window | null | undefined, data: unknown): boolean {
  if (!isFromPreviewFrame(e, previewUrl, frameWindow)) return false;
  return isRecord(data) && typeof data.type === "string" && data.type.startsWith("paperboy:");
}
