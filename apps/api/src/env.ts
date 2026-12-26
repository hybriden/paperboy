import { z } from "zod";

// Why: Compose passes every variable through, as an empty string when the host has none.
const emptyToUndefined = (v: unknown): unknown => (v === "" ? undefined : v);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(8091),
  SESSION_SECRET: z.string().min(16).default("dev-session-secret-change-me-min-32-chars"),
  CSRF_SECRET: z.string().min(16).default("dev-csrf-secret-change-me-min-32-chars-long"),
  // Why: TOTP login is passwordless, so a publicly known MFA_SECRET turns one leaked user row into an account takeover.
  MFA_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  PREVIEW_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Why: The CSRF check compares this to the Origin header exactly, so a trailing slash or path would refuse every admin mutation.
  CORS_ORIGIN: z
    .string()
    .default("http://localhost:8090")
    .transform((v, ctx) => {
      try {
        return new URL(v).origin;
      } catch {
        ctx.addIssue({ code: "custom", message: `CORS_ORIGIN must be a full URL such as https://cms.example.com (got "${v}")` });
        return z.NEVER;
      }
    }),
  PUBLIC_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  MCP_PUBLIC_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  MEDIA_PUBLIC_BASE: z.string().default(""),
  UPLOADS_DIR: z.string().default("/app/uploads"),
  ADMIN_DIST_DIR: z.preprocess(emptyToUndefined, z.string().optional()),
  MCP_UPSTREAM_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine((v) => /^https?:\/\//.test(v) && URL.canParse(v), { error: "MCP_UPSTREAM_URL must be an http(s) URL such as http://mcp:8093" })
      .optional(),
  ),
  MCP_EMBEDDED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ALLOW_INSECURE_COOKIES: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Why: AI_MODEL has no default here, because an Anthropic default would leak into OpenAI configurations.
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  AI_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["anthropic", "openai"]).optional()),
  AI_MODEL: z.string().optional(),
  UNSPLASH_ACCESS_KEY: z.string().optional(),
  LOGIN_RATE_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  DELIVERY_RATE_MAX: z.coerce.number().int().positive().default(6000),
  FORM_SUBMIT_RATE_MAX: z.coerce.number().int().positive().default(10),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  SUBMISSION_RETENTION_DAYS: z.coerce.number().int().positive().default(365),
  MAIL_PROVIDER: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  RESEND_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_MAX_PER_FORM_PER_HOUR: z.coerce.number().int().positive().default(20),
  WEBHOOK_DELIVERY_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(90),
  AUDIT_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(0),
  TRUST_PROXY: z.string().default("false"),
});

// Why: A hop count ignores the connecting address, so anyone with direct access could spoof their IP and host (GHSA-3m5p-2c4r-xxw2).
export function parseTrustProxy(value: string): boolean | string[] {
  const v = value.trim();
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^\d+$/.test(v)) {
    throw new Error(
      `TRUST_PROXY="${v}" is a hop count, which no longer does what it looks like: that form ` +
        `ignores the connecting address, so X-Forwarded-* stays spoofable by anyone who can reach ` +
        `this origin directly (GHSA-3m5p-2c4r-xxw2 — fastify 5.12.1 disabled it at runtime). Use a ` +
        `value that validates the peer instead: a CIDR or CSV of the proxies in front ` +
        `(TRUST_PROXY=172.18.0.0/16), a proxy-addr preset (loopback, linklocal, uniquelocal), ` +
        `"true" to trust every hop, or "false" to trust none.`,
    );
  }
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

export type Env = z.infer<typeof EnvSchema>;

export const EMBEDDED_MCP_PORT = 8093;

const INSECURE_DEFAULTS = [
  "dev-session-secret-change-me-min-32-chars",
  "dev-csrf-secret-change-me-min-32-chars-long",
];
const PLACEHOLDER_SECRET = /change-me|please-override/i;

function looksInsecure(secret: string): boolean {
  return INSECURE_DEFAULTS.includes(secret) || PLACEHOLDER_SECRET.test(secret);
}

export function loadEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): Env {
  const raw = { ...process.env, ...overrides };
  if (!raw.API_PORT && raw.PORT) raw.API_PORT = raw.PORT;
  const env = EnvSchema.parse(raw);
  if (env.MCP_EMBEDDED) {
    if (env.MCP_UPSTREAM_URL) {
      throw new Error(
        `Refusing to start: MCP_EMBEDDED=true runs the MCP server inside this process, but MCP_UPSTREAM_URL also points /mcp at ${env.MCP_UPSTREAM_URL}. Unset one: MCP_UPSTREAM_URL for a separate MCP service, or MCP_EMBEDDED for none.`,
      );
    }
    env.MCP_UPSTREAM_URL = `http://127.0.0.1:${EMBEDDED_MCP_PORT}`;
  }
  if (env.NODE_ENV === "production") {
    if (looksInsecure(env.SESSION_SECRET) || looksInsecure(env.CSRF_SECRET)) {
      throw new Error("Refusing to start: SESSION_SECRET/CSRF_SECRET must be set to non-default values in production");
    }
    if (env.PREVIEW_SECRET !== undefined && looksInsecure(env.PREVIEW_SECRET)) {
      throw new Error(
        "Refusing to start: PREVIEW_SECRET must be set to a non-default value in production — it signs the preview tokens that grant draft access. Generate one with `openssl rand -hex 32` (scripts/setup.sh does this), or leave it unset to disable in-editor preview.",
      );
    }
    if (env.MFA_SECRET !== undefined && looksInsecure(env.MFA_SECRET)) {
      throw new Error(
        "Refusing to start: MFA_SECRET must be set to a non-default value in production — it encrypts TOTP secrets and stored API keys, and 2FA login is passwordless. Generate one with `openssl rand -hex 32`, or leave MFA_SECRET unset to derive the key from SESSION_SECRET.",
      );
    }
    if (!env.COOKIE_SECURE && !env.ALLOW_INSECURE_COOKIES) {
      throw new Error(
        "Refusing to start: COOKIE_SECURE must be true in production (set ALLOW_INSECURE_COOKIES=true only for non-TLS internal demos)",
      );
    }
  }
  if (env.NODE_ENV === "production" && !env.COOKIE_SECURE) {
    console.warn("[paperboy] WARNING: cookies are not Secure — only acceptable behind a trusted non-TLS boundary.");
  }
  return env;
}
