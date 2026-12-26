import { constantTimeEqual, verifyPreviewToken, verifySitePreviewToken } from "@paperboycms/client/preview-token";

const DEV_PREVIEW_SECRET = "dev-preview-secret-change-me";

// Why: The committed default secret is public, so it must never match in production.
export function matchesPreviewSecret(provided: string | null | undefined): boolean {
  if (!provided) return false;
  const secret = process.env.PREVIEW_SECRET ?? DEV_PREVIEW_SECRET;
  if (process.env.NODE_ENV === "production" && secret === DEV_PREVIEW_SECRET) return false;
  return constantTimeEqual(provided, secret);
}

// Why: One secret signs every site's tokens, so without the site proof a token from another site opens this one's drafts.
export async function matchesPreviewToken(provided: string | null | undefined, siteProof?: string | null): Promise<boolean> {
  if (!provided) return false;
  const secret = process.env.PREVIEW_SECRET ?? DEV_PREVIEW_SECRET;
  if (process.env.NODE_ENV === "production" && secret === DEV_PREVIEW_SECRET) return false;
  const site = process.env.PAPERBOY_SITE_ID?.trim();
  return site ? verifySitePreviewToken(secret, provided, siteProof, site) : verifyPreviewToken(secret, provided);
}

export async function isPreviewRequest(
  draftModeEnabled: boolean,
  sp: Record<string, string | string[] | undefined>,
): Promise<boolean> {
  if (draftModeEnabled) return true;
  if (await matchesPreviewToken(typeof sp.pbt === "string" ? sp.pbt : undefined, typeof sp.pbs === "string" ? sp.pbs : undefined)) return true;
  return matchesPreviewSecret(typeof sp.pb === "string" ? sp.pb : undefined);
}

// Why: A crafted locale could turn the target into //evil.com, which browsers read as another site.
export function safeRedirectLocation(target: string): string {
  return `/${target.replace(/^\/+/, "")}`;
}
