export function buildContentSecurityPolicy(frameAncestors: string): string {
  return [`frame-ancestors ${frameAncestors}`, "object-src 'none'", "base-uri 'self'"].join("; ");
}

// Why: Sec-Fetch-Dest cannot be forged by a page and survives a click inside the iframe, where the preview token is gone.
export function frameAncestorsFor(input: {
  secFetchDest: string | null;
  hasPreviewCredential: boolean;
  hostname: string;
  adminOrigins: string[];
  isProduction?: boolean;
}): string {
  // Why: Browsers without Sec-Fetch-Dest can only preview through the credential.
  const framed =
    input.secFetchDest === "iframe" ||
    input.secFetchDest === "frame" ||
    (input.secFetchDest === null && input.hasPreviewCredential);
  if (!framed) return "'none'";

  // Why: In production, localhost origins would let any process on a visitor's machine frame the site.
  const devOrigins = input.isProduction ? [] : ["http://localhost:8090", "http://localhost:8093"];
  return [
    "'self'",
    input.hostname ? `http://${input.hostname}:8090` : "",
    input.hostname ? `https://${input.hostname}:8090` : "",
    ...devOrigins,
    ...input.adminOrigins,
  ]
    .filter(Boolean)
    .join(" ");
}

export function adminOriginsFromEnv(): string[] {
  return (process.env.ADMIN_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}
