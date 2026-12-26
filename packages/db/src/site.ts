import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { AI_PROVIDERS, type AiConfig, type AiProvider, type AiReasoningEffort, AI_REASONING_EFFORTS, DEFAULT_AI_MODELS, DEFAULT_OPENAI_BASE_URL, LocalePrefix, SeoFilesConfig, parseSeoFilesConfig, trimTrailingSlashes } from "@paperboy/shared";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { isRecord, oneOf } from "./narrow.js";
import { type AccessContext, loadAuthorized, requirePermission } from "./scope.js";
import { contentItem, site, siteSetting } from "./schema.js";
import { decryptSecret, encryptSecret } from "./totp.js";
import { announceDeliveryChange } from "./webhooks.js";

/**
 * Site settings. The preview origin + start page are PER-SITE (on the `site`
 * entity, migration 0013) — scoped to the active site (ctx.siteId / a passed
 * siteId). AI key/model + agentReview are instance-global (site_setting). Don't
 * add a per-site path that ignores the active site.
 */

const AI_API_KEY = "aiApiKey";
const AI_MODEL_KEY = "aiModel";
const AI_PROVIDER_KEY = "aiProvider";
const AI_BASE_URL_KEY = "aiBaseUrl";
const AI_REASONING_KEY = "aiReasoningEffort";

export async function getSetting(db: Database, key: string): Promise<unknown> {
  const rows = await db.select().from(siteSetting).where(eq(siteSetting.key, key)).limit(1);
  return rows[0]?.value ?? null;
}

export async function putSetting(db: Database, key: string, value: unknown): Promise<void> {
  await db
    .insert(siteSetting)
    .values({ key, value: value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: siteSetting.key, set: { value: value, updatedAt: new Date() } });
}

async function deleteSetting(db: Database, key: string): Promise<void> {
  await db.delete(siteSetting).where(eq(siteSetting.key, key));
}

const putOrDelete = (db: Database, key: string, value: Record<string, unknown> | null): Promise<void> =>
  value ? putSetting(db, key, value) : deleteSetting(db, key);

async function getSettingField(db: Database, key: string, field: string): Promise<unknown> {
  const value = await getSetting(db, key);
  return isRecord(value) ? value[field] : undefined;
}

const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** The documentId of the page served at "/" for a site (or null if unset). */
export async function getStartPageId(db: Database, siteId: string): Promise<string | null> {
  const rows = await db.select({ id: site.startPageId }).from(site).where(eq(site.id, siteId)).limit(1);
  return rows[0]?.id ?? null;
}

/** Set (or clear, with null) the ACTIVE site's start page. Must be an in-site page. */
export async function setStartPage(db: Database, ctx: AccessContext, documentId: string | null): Promise<void> {
  requirePermission(ctx, "content.publish");
  if (documentId) {
    const item = await loadAuthorized(db, ctx, documentId); // confines to the active site + scope
    if (item.kind !== "page") throw Errors.badRequest("Only a page can be the start page");
  }
  await db.update(site).set({ startPageId: documentId }).where(eq(site.id, ctx.siteId));
  announceDeliveryChange(db, ctx.siteId, "start-page", documentId ?? undefined);
}

/** The front-end origin used to build preview links for a site (or "" if unset). */
export async function getPreviewBaseUrl(db: Database, siteId: string): Promise<string> {
  const rows = await db.select({ url: site.previewBaseUrl }).from(site).where(eq(site.id, siteId)).limit(1);
  return rows[0]?.url ?? "";
}

/** Set (or clear, with "") the ACTIVE site's preview base URL. */
export async function setPreviewBaseUrl(db: Database, ctx: AccessContext, url: string): Promise<void> {
  requirePermission(ctx, "site.manage");
  const trimmed = trimTrailingSlashes(url.trim()); // drop trailing slash
  if (trimmed && !/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    throw Errors.badRequest("Preview URL must be a full http(s):// URL");
  }
  await db.update(site).set({ previewBaseUrl: trimmed || null }).where(eq(site.id, ctx.siteId));
}

const FILE_KEYS = ["robotsExtra", "llmsSummary", "llmsOverride", "securityContact", "securityPolicyUrl", "securityLanguages"] as const;
type SiteFilesInput = { indexNow?: boolean } & { [K in Exclude<keyof SeoFilesConfig, "indexNowKey">]?: string | null };

function nextSeoFiles(current: unknown, input: SiteFilesInput): SeoFilesConfig {
  const { indexNowKey, ...files } = parseSeoFilesConfig(current);
  for (const k of FILE_KEYS) {
    const v = input[k];
    if (v !== undefined) files[k] = v?.trim() || undefined;
  }
  if (files.securityContact && !files.securityContact.includes("@") && !/^(mailto:|https:)/i.test(files.securityContact)) {
    throw Errors.badRequest(
      'security.txt Contact must be an email, a mailto: URI or an https:// URL (RFC 9116). Example: "security@example.com"',
    );
  }
  // The key is ours to mint: switching on keeps an existing one, so the hosted file stays valid.
  const key = input.indexNow === true ? (indexNowKey ?? randomBytes(16).toString("hex")) : indexNowKey;
  return SeoFilesConfig.parse(input.indexNow === false ? files : { ...files, indexNowKey: key }); // max lengths enforced, self-teaching 422 on violation
}

/**
 * Per-site public-files config (Settings → General): the canonical PUBLIC origin
 * (absolute URLs in sitemap/robots/llms — distinct from the preview URL, which
 * may point at staging) + the editor-controlled robots/llms/security.txt
 * fields. Same permission as the preview URL (site chrome, content.publish).
 * Per field: undefined = unchanged; null/"" = clear.
 */
export async function setSiteFilesConfig(
  db: Database,
  ctx: AccessContext,
  input: { canonicalBaseUrl?: string | null; localePrefix?: LocalePrefix } & SiteFilesInput,
): Promise<void> {
  requirePermission(ctx, "site.manage");
  const rows = await db.select().from(site).where(eq(site.id, ctx.siteId)).limit(1);
  if (!rows[0]) throw Errors.notFound("Site");
  const patch: Partial<typeof site.$inferInsert> = {};
  if (input.canonicalBaseUrl !== undefined) {
    const url = trimTrailingSlashes(input.canonicalBaseUrl?.trim() ?? "");
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) {
      throw Errors.badRequest('Canonical base URL must be a full http(s):// URL, e.g. "https://www.example.com"');
    }
    patch.canonicalBaseUrl = url || null;
  }
  // How the frontend spells locales in URLs — sitemap/llms URLs and redirect paths follow it.
  if (input.localePrefix !== undefined) patch.localePrefix = LocalePrefix.parse(input.localePrefix);
  if (FILE_KEYS.some((k) => input[k] !== undefined) || input.indexNow !== undefined) patch.seoFiles = nextSeoFiles(rows[0].seoFiles, input);
  if (Object.keys(patch).length) {
    await db.update(site).set(patch).where(eq(site.id, ctx.siteId));
    announceDeliveryChange(db, ctx.siteId, "site-settings");
  }
}

/** Read-only site config surface for the admin (the ACTIVE site's start page + preview URL). */
export async function getSiteConfig(db: Database, ctx: AccessContext): Promise<{ startPageId: string | null; previewBaseUrl: string }> {
  requirePermission(ctx, "content.read");
  const [previewBaseUrl, id] = await Promise.all([getPreviewBaseUrl(db, ctx.siteId), getStartPageId(db, ctx.siteId)]);
  // If the configured start page was trashed/deleted/moved out of the site, report
  // null so the UI/web fall back.
  if (!id) return { startPageId: null, previewBaseUrl };
  const rows = await db
    .select({ id: contentItem.id })
    .from(contentItem)
    .where(and(eq(contentItem.documentId, id), eq(contentItem.siteId, ctx.siteId)))
    .limit(1);
  return { startPageId: rows[0] ? id : null, previewBaseUrl };
}

/* ------------------------------ agent review ------------------------------ */

const AGENT_REVIEW_KEY = "agentReview";

/** Whether agent (MCP) drafts must be human-approved before an AGENT may publish them. */
export async function getAgentReviewRequired(db: Database): Promise<boolean> {
  return (await getSettingField(db, AGENT_REVIEW_KEY, "required")) === true;
}

/** Toggle the agent-review publish gate (Admin only; default off). */
export async function setAgentReviewRequired(db: Database, ctx: AccessContext, required: boolean): Promise<void> {
  requirePermission(ctx, "user.manage");
  await putSetting(db, AGENT_REVIEW_KEY, { required });
}

/* ------------------------------- AI provider ------------------------------- */

/** The stored AI configuration, decrypted. `keyProvider` is the provider the key
 *  was SAVED under — a key is bound to its provider (see resolveAiRuntimeConfig). */
export interface StoredAiConfig {
  provider: AiProvider | null;
  apiKey: string | null;
  keyProvider: AiProvider | null;
  model: string | null;
  baseUrl: string | null;
  reasoningEffort: AiReasoningEffort | null;
  /** A key IS stored but the current MFA_SECRET/SESSION_SECRET cannot open it (rotated). */
  undecryptable: boolean;
}

/**
 * The AI config stored in the CMS. The key is AES-GCM encrypted at rest — same
 * scheme/key as TOTP secrets; a key that can't be decrypted (e.g. secret
 * rotated) is unusable, and the status says so rather than "not configured".
 */
export async function getStoredAiConfig(db: Database): Promise<StoredAiConfig> {
  const stored = await getSetting(db, AI_API_KEY);
  const keyRow = isRecord(stored) ? stored : {};
  const cipher = nonEmpty(keyRow.cipher);
  let apiKey: string | null = null;
  let undecryptable = false;
  if (cipher) {
    try {
      apiKey = decryptSecret(cipher, "ai.key");
    } catch {
      undecryptable = true;
    }
  }
  const provider = oneOf(AI_PROVIDERS, await getSettingField(db, AI_PROVIDER_KEY, "provider"));
  const model = nonEmpty(await getSettingField(db, AI_MODEL_KEY, "model"));
  const baseUrl = nonEmpty(await getSettingField(db, AI_BASE_URL_KEY, "url"));
  const reasoningEffort = oneOf(AI_REASONING_EFFORTS, await getSettingField(db, AI_REASONING_KEY, "effort"));
  // Keys stored before providers existed are Anthropic keys by definition.
  const savedUnder = keyRow.provider === undefined ? "anthropic" : oneOf(AI_PROVIDERS, keyRow.provider);
  return { provider, apiKey, keyProvider: apiKey ? savedUnder : null, model, baseUrl, reasoningEffort, undecryptable };
}

function parseAiBaseUrl(input: string | null | undefined): string {
  const url = trimTrailingSlashes(input?.trim() ?? "");
  if (url && !/^https?:\/\/[^\s]+$/i.test(url)) {
    throw Errors.badRequest('AI base URL must be a full http(s):// URL, e.g. "https://api.openai.com/v1" or "http://localhost:11434/v1"');
  }
  return url;
}

function assertReasoningEffort(effort: AiReasoningEffort | null | undefined): void {
  if (effort && !AI_REASONING_EFFORTS.includes(effort)) {
    throw Errors.badRequest(`Reasoning effort must be one of: ${AI_REASONING_EFFORTS.join(", ")} (or null for the provider default)`);
  }
}

/**
 * Set or clear the AI provider config (Admin only). For each field: `undefined`
 * leaves it unchanged; null/"" clears it. The key is encrypted at rest and
 * SAVED BOUND to the active provider; switching provider therefore CLEARS a
 * key bound to the old one, and so does changing the base URL without
 * re-entering the key — a key must never be sent to a different
 * endpoint than it was entered for (an admin-set baseUrl would otherwise be a
 * key-exfiltration channel for the previous provider's key).
 */
export async function setAiConfig(
  db: Database,
  ctx: AccessContext,
  input: { provider?: AiProvider; apiKey?: string | null; model?: string | null; baseUrl?: string | null; reasoningEffort?: AiReasoningEffort | null },
): Promise<void> {
  requirePermission(ctx, "user.manage");
  // Validate everything BEFORE the first write. The key used to be stored and
  // the base URL refused afterwards: a 400, but the new key was already saved,
  // bound to the OLD endpoint, and the next call sent it there.
  const url = parseAiBaseUrl(input.baseUrl);
  const effort = input.reasoningEffort;
  assertReasoningEffort(effort);
  const stored = await getStoredAiConfig(db);
  const provider = input.provider ?? stored.provider ?? "anthropic";
  const keepsStoredKey = !!stored.apiKey && input.apiKey === undefined;
  if (input.provider !== undefined) {
    await putSetting(db, AI_PROVIDER_KEY, { provider: input.provider });
    if (keepsStoredKey && stored.keyProvider !== input.provider) await deleteSetting(db, AI_API_KEY);
  }
  if (input.apiKey !== undefined) {
    const key = input.apiKey?.trim();
    await putOrDelete(db, AI_API_KEY, key ? { cipher: encryptSecret(key, "ai.key"), provider } : null);
  }
  if (input.model !== undefined) {
    const model = input.model?.trim();
    await putOrDelete(db, AI_MODEL_KEY, model ? { model } : null);
  }
  if (input.baseUrl !== undefined) {
    // The key is bound to its ENDPOINT as well as its provider: moving the
    // base URL without re-entering the key clears it, or the next Test / model
    // list would send the stored key to whatever host was just typed in.
    if ((url || null) !== stored.baseUrl && keepsStoredKey) await deleteSetting(db, AI_API_KEY);
    await putOrDelete(db, AI_BASE_URL_KEY, url ? { url } : null);
  }
  if (effort !== undefined) await putOrDelete(db, AI_REASONING_KEY, effort ? { effort } : null);
}

/** The env-side AI settings (process.env shaped — both the API and the MCP server pass theirs). */
export interface AiEnv {
  AI_PROVIDER?: string;
  ANTHROPIC_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  AI_MODEL?: string;
}

/** The resolved runtime config plus where the key came from (for the status UI). */
export interface ResolvedAiConfig extends AiConfig {
  source: "db" | "env" | "none" | "undecryptable";
}

function envProviderOf(env: AiEnv): AiProvider | null {
  const named = oneOf(AI_PROVIDERS, env.AI_PROVIDER);
  if (named) return named;
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  return env.OPENAI_API_KEY ? "openai" : null;
}

/**
 * Resolve the effective AI config — the ONE place the DB settings and the env
 * fallbacks combine, shared by the API routes and the MCP server.
 *
 * Safety rule: key, provider and baseUrl resolve AS A UNIT from one source. A
 * stored (DB) key wins, and is only used under the provider it was saved for;
 * otherwise the env unit applies, where each vendor's env key is bound to its
 * own provider (ANTHROPIC_API_KEY → anthropic, OPENAI_API_KEY → openai) and the
 * base URL comes only from OPENAI_BASE_URL. Units never mix: a DB-set provider
 * or baseUrl can never cause an env key to be sent somewhere its owner didn't
 * configure. Only the model may cross sources (it is not a secret).
 */
export async function resolveAiRuntimeConfig(db: Database, env: AiEnv): Promise<ResolvedAiConfig> {
  const stored = await getStoredAiConfig(db);
  // "" counts as unset (compose passes AI_MODEL through even when empty).
  const modelFor = (provider: AiProvider): string => stored.model || env.AI_MODEL?.trim() || DEFAULT_AI_MODELS[provider];
  const reasoningEffort = stored.reasoningEffort ?? undefined;

  if (stored.apiKey && stored.keyProvider) {
    const provider = stored.keyProvider;
    return {
      provider,
      apiKey: stored.apiKey,
      baseUrl: provider === "openai" ? (stored.baseUrl ?? DEFAULT_OPENAI_BASE_URL) : undefined,
      model: modelFor(provider),
      reasoningEffort,
      source: "db",
    };
  }
  const provider = stored.provider ?? envProviderOf(env) ?? "anthropic";
  const missingKeySource = stored.undecryptable ? "undecryptable" : "none";
  const envKey = provider === "openai" ? env.OPENAI_API_KEY : env.ANTHROPIC_API_KEY;
  return {
    provider,
    apiKey: envKey || undefined,
    baseUrl: provider === "openai" ? (trimTrailingSlashes(env.OPENAI_BASE_URL?.trim() ?? "") || DEFAULT_OPENAI_BASE_URL) : undefined,
    model: modelFor(provider),
    reasoningEffort,
    source: envKey ? "env" : missingKeySource,
  };
}
