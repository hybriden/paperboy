import { trimTrailingSlashes } from "@paperboy/shared";

function requiredDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url) return url;
  console.error("[paperboy-mcp] DATABASE_URL is required");
  process.exit(1);
}
export const DATABASE_URL = requiredDatabaseUrl();
export const MCP_TOKEN = process.env.MCP_TOKEN || undefined;
export const MCP_LOGIN =
  process.env.MCP_EMAIL && process.env.MCP_PASSWORD ? { email: process.env.MCP_EMAIL, password: process.env.MCP_PASSWORD } : undefined;
export const PAPERBOY_SITE = process.env.PAPERBOY_SITE || undefined;

export const AI_ENV = {
  AI_PROVIDER: process.env.AI_PROVIDER,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  AI_MODEL: process.env.AI_MODEL,
};
export const UNSPLASH_ACCESS_KEY = process.env.UNSPLASH_ACCESS_KEY;
export const UPLOADS_DIR = process.env.UPLOADS_DIR ?? "/app/uploads";

export const MCP_HTTP_PORT = process.env.MCP_HTTP_PORT ? Number(process.env.MCP_HTTP_PORT) : undefined;
if (MCP_HTTP_PORT !== undefined && !(Number.isInteger(MCP_HTTP_PORT) && MCP_HTTP_PORT > 0 && MCP_HTTP_PORT < 65536)) {
  console.error(`[paperboy-mcp] MCP_HTTP_PORT must be a TCP port (1–65535), got "${process.env.MCP_HTTP_PORT}"`);
  process.exit(1);
}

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

// Why: The seeded demo login is public, so falling back to it would start an unconfigured server as admin.
if (!MCP_TOKEN && !MCP_LOGIN && !OAUTH_RESOURCE) {
  console.error(
    "[paperboy-mcp] No credentials: set MCP_TOKEN (mint one in Settings → Agent access), or MCP_EMAIL and MCP_PASSWORD — or, in HTTP mode, PUBLIC_URL so clients sign in with OAuth",
  );
  process.exit(1);
}
export const MCP_HTTP_PATH = process.env.MCP_HTTP_PATH ?? "/mcp";
