import { trimTrailingSlashes } from "@paperboy/shared";

function requiredDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  console.error("[paperboy-mcp] DATABASE_URL is required");
  process.exit(1);
}
export const DATABASE_URL = requiredDatabaseUrl();
// "" counts as unset: compose passes `MCP_TOKEN: ${MCP_TOKEN:-}` through empty.
export const MCP_TOKEN = process.env.MCP_TOKEN || undefined; // a Paperboy-issued MCP token (preferred)
export const MCP_LOGIN =
  process.env.MCP_EMAIL && process.env.MCP_PASSWORD ? { email: process.env.MCP_EMAIL, password: process.env.MCP_PASSWORD } : undefined;
// Multisite: this process acts in ONE site, given as a site id or slug. Unset
// means the Default site — which is why an agent pointed at an instance with a
// second site read nothing but the Default's content. A per-REQUEST site is
// deliberately not offered: `ctx` is a single module-level identity that HTTP
// mode reassigns per request, and that is only safe while every request resolves
// to the same one. One server, one site.
export const PAPERBOY_SITE = process.env.PAPERBOY_SITE || undefined;

// AI config resolves PER CALL through the same chokepoint as the API: a config
// stored in the CMS (Settings → AI provider) wins over these env fallbacks, and each
// env key is bound to its own provider (ANTHROPIC_API_KEY → anthropic,
// OPENAI_API_KEY [+ OPENAI_BASE_URL] → openai; AI_PROVIDER picks when both are
// set). Previously env-only, so a key configured in the admin didn't reach MCP.
export const AI_ENV = {
  AI_PROVIDER: process.env.AI_PROVIDER,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  AI_MODEL: process.env.AI_MODEL,
};
// Stock images: env fallback for the Unsplash key (a CMS-stored key wins), and
// the uploads dir imports are written to — MUST be the same volume the API's
// /api/v1/media serves, or imported files 404.
export const UNSPLASH_ACCESS_KEY = process.env.UNSPLASH_ACCESS_KEY;
export const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "/app/uploads";

// Set MCP_HTTP_PORT to serve over Streamable HTTP (for remote clients like
// harmonix) instead of stdio. Each request acts as the user its credential
// belongs to — an OAuth access token, any unrevoked minted token, or the boot
// MCP_TOKEN — so one server serves many people, and "mint a token in Settings →
// MCP, paste it into the client" works with no server restart.
export const MCP_HTTP_PORT = process.env.MCP_HTTP_PORT ? Number(process.env.MCP_HTTP_PORT) : undefined;
if (MCP_HTTP_PORT !== undefined && !(Number.isInteger(MCP_HTTP_PORT) && MCP_HTTP_PORT > 0 && MCP_HTTP_PORT < 65536)) {
  console.error(`[paperboy-mcp] MCP_HTTP_PORT must be a TCP port (1–65535), got "${process.env.MCP_HTTP_PORT}"`);
  process.exit(1);
}

/**
 * OAuth (HTTP mode): the public URL of this MCP endpoint — the resource OAuth
 * tokens are issued for, and what a 401 points clients at. Unset =
 * {PUBLIC_URL}/mcp, the same default the API uses; both unset = OAuth off.
 * With OAuth on, the process needs no identity of its own: each request acts as
 * the user whose token it presents.
 */
function publicUrl(name: string, value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return trimTrailingSlashes(`${url.origin}${url.pathname}`);
  } catch {
    console.error(`[paperboy-mcp] ${name} must be a full URL such as https://cms.example.com (got "${value}")`);
    process.exit(1);
  }
}
export const PUBLIC_URL = publicUrl("PUBLIC_URL", process.env.PUBLIC_URL);
export const MCP_PUBLIC_URL = publicUrl("MCP_PUBLIC_URL", process.env.MCP_PUBLIC_URL) ?? (PUBLIC_URL ? `${PUBLIC_URL}/mcp` : undefined);
export const OAUTH_RESOURCE = MCP_HTTP_PORT ? MCP_PUBLIC_URL : undefined;

// No fallback identity: the seeded demo login is a published constant in this
// public repo, so defaulting to it booted an unconfigured server as admin.
if (!MCP_TOKEN && !MCP_LOGIN && !OAUTH_RESOURCE) {
  console.error(
    "[paperboy-mcp] No credentials: set MCP_TOKEN (mint one in Settings → Agent access), or MCP_EMAIL and MCP_PASSWORD — or, in HTTP mode, PUBLIC_URL so clients sign in with OAuth",
  );
  process.exit(1);
}
export const MCP_HTTP_PATH = process.env.MCP_HTTP_PATH ?? "/mcp";
