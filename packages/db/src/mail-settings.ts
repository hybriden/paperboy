import { MAIL_PROVIDERS, type MailProvider, SMTP_SECURITIES, type SmtpSecurity, parseMailbox, submissionsUrl } from "@paperboy/shared";
import { eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import type { MailConfig } from "./mail.js";
import { isRecord, isStringArray, oneOf } from "./narrow.js";
import { siteSetting } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { getSetting, putSetting } from "./site.js";
import { decryptSecret, encryptSecret } from "./totp.js";

const CONFIG_KEY = "mailConfig";
const SECRET_KEY = "mailSecret";
const DOMAINS_KEY = "mailAllowedDomains";

export type { MailProvider, SmtpSecurity };

interface StoredConfig {
  provider: MailProvider;
  from: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: SmtpSecurity;
  smtpUser?: string;
}

const endpointOf = (c: StoredConfig): string =>
  c.provider === "resend" ? "resend" : `smtp:${c.smtpHost ?? ""}:${c.smtpPort ?? ""}:${c.smtpSecurity ?? ""}:${c.smtpUser ?? ""}`;

const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function parseStoredConfig(v: unknown): StoredConfig | null {
  if (!isRecord(v)) return null;
  const provider = oneOf(MAIL_PROVIDERS, v.provider);
  if (!provider) return null;
  const from = text(v.from) ?? "";
  if (provider === "resend") return { provider, from };
  return {
    provider,
    from,
    smtpHost: text(v.smtpHost),
    smtpPort: typeof v.smtpPort === "number" ? v.smtpPort : undefined,
    smtpSecurity: oneOf(SMTP_SECURITIES, v.smtpSecurity) ?? undefined,
    smtpUser: text(v.smtpUser),
  };
}

export interface StoredMailSettings {
  config: StoredConfig | null;
  secret: string | null;
  undecryptable: boolean;
  allowedDomains: string[];
}

export async function getStoredMailSettings(db: Database): Promise<StoredMailSettings> {
  const config = parseStoredConfig(await getSetting(db, CONFIG_KEY));
  const row = await getSetting(db, SECRET_KEY);
  let secret: string | null = null;
  let undecryptable = false;
  if (config && isRecord(row) && typeof row.cipher === "string" && row.cipher && row.endpoint === endpointOf(config)) {
    try {
      secret = decryptSecret(row.cipher, "mail.secret");
    } catch {
      undecryptable = true;
    }
  }
  const stored = await getSetting(db, DOMAINS_KEY);
  const allowedDomains = isRecord(stored) ? stored.domains : undefined;
  if (allowedDomains !== undefined && !isStringArray(allowedDomains)) throw new Error("The stored recipient domains for form email are not a list of domains");
  return { config, secret, undecryptable, allowedDomains: allowedDomains ?? [] };
}

export interface MailSettingsInput {
  provider?: MailProvider | null;
  from?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: SmtpSecurity;
  smtpUser?: string;
  secret?: string | null;
  allowedDomains?: string[];
}

const HOST_RE = /^[a-z0-9.-]+$/i;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function parseDomains(input: string[]): string[] {
  const domains = [...new Set(input.map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];
  const bad = domains.filter((d) => !DOMAIN_RE.test(d));
  if (bad.length) throw Errors.badRequest(`Not a domain: ${bad.join(", ")}. Write domains like "example.com", one per entry.`);
  return domains;
}

function smtpFields(input: MailSettingsInput, prev: StoredConfig | null): Pick<StoredConfig, "smtpHost" | "smtpPort" | "smtpSecurity" | "smtpUser"> {
  const host = (input.smtpHost ?? prev?.smtpHost ?? "").trim().toLowerCase();
  if (!HOST_RE.test(host)) throw Errors.badRequest('SMTP host must be a host name, e.g. "smtp.example.com".');
  const security = input.smtpSecurity ?? prev?.smtpSecurity ?? "starttls";
  const port = input.smtpPort ?? prev?.smtpPort ?? (security === "tls" ? 465 : 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Errors.badRequest("SMTP port must be 1-65535 (465 for TLS, 587 for STARTTLS).");
  return { smtpHost: host, smtpPort: port, smtpSecurity: security, smtpUser: (input.smtpUser ?? prev?.smtpUser ?? "").trim() };
}

const CONFIG_FIELDS = ["provider", "from", "smtpHost", "smtpPort", "smtpSecurity", "smtpUser"] as const;

function nextConfig(input: MailSettingsInput, prev: StoredConfig | null): StoredConfig | null {
  const touched = CONFIG_FIELDS.some((k) => input[k] !== undefined);
  if (input.provider === null || (!touched && input.secret === undefined)) return null;
  const provider = input.provider ?? prev?.provider;
  if (!provider) throw Errors.badRequest('Choose a provider first: "smtp" or "resend".');
  const from = input.from ?? prev?.from ?? "";
  if (!parseMailbox(from)) {
    throw Errors.badRequest('From must be an address on a domain verified at the provider, e.g. "Paperboy <noreply@cms.example.com>".');
  }
  return { provider, from: from.trim(), ...(provider === "smtp" ? smtpFields(input, prev) : {}) };
}

export async function setMailSettings(db: Database, ctx: AccessContext, input: MailSettingsInput): Promise<void> {
  requirePermission(ctx, "user.manage");
  const domains = input.allowedDomains === undefined ? undefined : parseDomains(input.allowedDomains);
  const prev = (await getStoredMailSettings(db)).config;
  const next = nextConfig(input, prev);

  if (domains !== undefined) {
    if (domains.length) await putSetting(db, DOMAINS_KEY, { domains });
    else await deleteSetting(db, DOMAINS_KEY);
  }
  if (input.provider === null) {
    await deleteSetting(db, CONFIG_KEY);
    await deleteSetting(db, SECRET_KEY);
    return;
  }
  if (!next) return;
  await putSetting(db, CONFIG_KEY, next);
  const secret = input.secret?.trim();
  if (secret) await putSetting(db, SECRET_KEY, { cipher: encryptSecret(secret, "mail.secret"), endpoint: endpointOf(next) });
  else if (input.secret !== undefined || !prev || endpointOf(prev) !== endpointOf(next)) await deleteSetting(db, SECRET_KEY);
}

const deleteSetting = (db: Database, key: string) => db.delete(siteSetting).where(eq(siteSetting.key, key));

export interface MailEnvConfig {
  env: MailConfig | null;
  adminUrl: string;
  maxPerFormPerHour: number;
}

export interface ResolvedMailConfig {
  config: MailConfig | null;
  source: "db" | "env" | "none";
  problem: string | null;
}

// Why: The two sources never mix, or a password from the environment could be sent to a host set in the CMS.
export async function resolveMailRuntimeConfig(db: Database, base: MailEnvConfig): Promise<ResolvedMailConfig> {
  const stored = await getStoredMailSettings(db);
  const allowedDomains = stored.allowedDomains.length ? stored.allowedDomains : undefined;
  const adminUrl = submissionsUrl(base.adminUrl);
  let problem: string | null = null;
  const c = stored.config;
  const from = c ? parseMailbox(c.from) : null;
  if (c && from) {
    if (stored.undecryptable) problem = "The stored secret can't be decrypted (MFA_SECRET or SESSION_SECRET changed). Enter it again.";
    else if (c.provider === "resend") {
      if (stored.secret) return { source: "db", problem: null, config: { transport: { kind: "resend", apiKey: stored.secret }, from, adminUrl, maxPerFormPerHour: base.maxPerFormPerHour, allowedDomains } };
      problem = "No Resend API key saved for this configuration.";
    } else if (c.smtpUser && !stored.secret) {
      problem = "No SMTP password saved for this host and user.";
    } else {
      const auth = c.smtpUser ? `${encodeURIComponent(c.smtpUser)}:${encodeURIComponent(stored.secret ?? "")}@` : "";
      const url = `${c.smtpSecurity === "tls" ? "smtps" : "smtp"}://${auth}${c.smtpHost}:${c.smtpPort}`;
      return { source: "db", problem: null, config: { transport: { kind: "smtp", url }, from, adminUrl, maxPerFormPerHour: base.maxPerFormPerHour, allowedDomains } };
    }
  }
  if (base.env) return { source: "env", problem, config: { ...base.env, allowedDomains } };
  return { source: "none", problem, config: null };
}
