import { trimTrailingSlashes } from "@paperboy/shared";

// Why: This guess is only for the plain published link; the framed URL carries the preview token and must never use it.
function fallbackWebUrl(): string {
  const env: unknown = import.meta.env.VITE_WEB_URL;
  if (typeof env === "string" && env) return env;
  if (typeof window !== "undefined") return `${window.location.protocol}//${window.location.hostname}:4321`;
  return "http://localhost:4321";
}

export function publicSiteUrl(
  site: { startPageId: string | null; previewBaseUrl: string } | undefined,
  locale: string,
  urlPath: string | null,
  documentId?: string,
): string {
  const base = trimTrailingSlashes(site?.previewBaseUrl || fallbackWebUrl());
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

export const blockPreviewPath = (documentId: string): string => `/preview/block/${documentId}`;
export const isStandaloneUrl = (urlPath: string | null | undefined): boolean =>
  !!urlPath?.startsWith("/preview/block/");
