import { trimTrailingSlashes } from "@paperboy/shared";

/** Fallback web origin for the "View on site" link when no preview URL is
 *  configured in Settings: derive it from the host the admin is loaded on. Only
 *  for that plain published link — the FRAMED preview never uses a guess: its
 *  URL carries the preview token and its origin is trusted for inbound bridge
 *  messages (see lib/preview-origin). */
function fallbackWebUrl(): string {
  const env: unknown = import.meta.env.VITE_WEB_URL;
  if (typeof env === "string" && env) return env;
  // 4321 is the Astro starter's dev port. It used to be 8092 (apps/web), but
  // that is opt-in now, so guessing it would frame a port nothing serves.
  if (typeof window !== "undefined") return `${window.location.protocol}//${window.location.hostname}:4321`;
  return "http://localhost:4321";
}

/**
 * Public (published) URL of a page on the end-user site. Shared by the preview
 * iframe (which appends the ?pbt=<token> draft param) and the "View on site"
 * shortcut in the publish menu (which opens it as-is — published perspective).
 */
export function publicSiteUrl(
  site: { startPageId: string | null; previewBaseUrl: string } | undefined,
  locale: string,
  urlPath: string | null,
  documentId?: string,
): string {
  const base = trimTrailingSlashes(site?.previewBaseUrl || fallbackWebUrl());
  // The start page is served at the front-end root ("/"), not at its slug path.
  const path = sitePath(isStartPage(site, documentId), urlPath);
  return `${base}/${encodeURIComponent(locale)}${path}`;
}

export function isStartPage(site: { startPageId: string | null } | undefined, documentId: string | undefined): boolean {
  return !!documentId && site?.startPageId === documentId;
}

export function sitePath(isStart: boolean, urlPath: string | null): string {
  if (isStart || !urlPath || urlPath === "/") return "";
  return urlPath;
}

/**
 * The frontend's STANDALONE BLOCK PREVIEW contract route (CLAUDE.md, apps/web
 * reference: [locale]/preview/block/[documentId]). One home for the admin's
 * builder (Editor) and detector (the hint below) — drifting apart would
 * silently kill the standalone diagnosis.
 */
export const blockPreviewPath = (documentId: string): string => `/preview/block/${documentId}`;
export const isStandaloneUrl = (urlPath: string | null | undefined): boolean =>
  !!urlPath?.startsWith("/preview/block/");
