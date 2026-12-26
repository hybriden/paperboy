import { asc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { contentVersion, locale, site } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { announceDeliveryChange } from "./webhooks.js";

/** The enabled locale codes — what the coercion chokepoint may unwrap a {locale: value} map against. */
export async function localeCodes(db: Database): Promise<string[]> {
  return (await listLocales(db)).map((l) => l.code);
}

/* -------------------------------- locales --------------------------------- */

export async function listLocales(db: Database) {
  return db.select().from(locale).where(eq(locale.enabled, true)).orderBy(asc(locale.sortIndex));
}

/**
 * The locale a request means when it doesn't say — for `siteId` if given.
 *
 * Never a hardcoded "en" pivot: on a Norwegian instance that would scaffold blank
 * `en` drafts and make delivery without `?locale=` return nothing.
 *
 * Order: the site's own `defaultLocale` → the globally default locale → "en" as an
 * absolute last resort (a brand-new database before any locale row exists).
 */
export async function resolveDefaultLocale(db: Database, siteId?: string): Promise<string> {
  if (siteId) {
    const rows = await db.select({ defaultLocale: site.defaultLocale }).from(site).where(eq(site.id, siteId)).limit(1);
    const code = rows[0]?.defaultLocale;
    if (code) return code;
  }
  const rows = await db.select({ code: locale.code }).from(locale).where(eq(locale.isDefault, true)).limit(1);
  return rows[0]?.code ?? "en";
}

/** All locales incl. disabled — powers the Languages management view. */
export async function listAllLocales(db: Database, ctx: AccessContext) {
  requirePermission(ctx, "contenttype.manage");
  return db.select().from(locale).orderBy(asc(locale.sortIndex));
}

// BCP-47-ish: a primary subtag plus optional region/script/variant subtags (e.g. "en", "nb", "en-US").
const LOCALE_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

async function assertFallback(db: Database, code: string, fallback: string | null): Promise<void> {
  if (!fallback) return;
  if (fallback === code) throw Errors.badRequest("A language cannot fall back to itself");
  const row = await db.select({ code: locale.code }).from(locale).where(eq(locale.code, fallback)).limit(1);
  if (!row[0]) throw Errors.badRequest(`Fallback language "${fallback}" does not exist`);
}

export async function createLocale(
  db: Database,
  ctx: AccessContext,
  input: { code: string; displayName: string; fallbackLocaleCode?: string | null },
): Promise<void> {
  requirePermission(ctx, "contenttype.manage");
  const code = input.code.trim();
  const displayName = input.displayName.trim();
  if (!LOCALE_CODE.test(code)) throw Errors.badRequest('Invalid language code — use a BCP-47 tag like "en" or "en-US"');
  if (!displayName) throw Errors.badRequest("Display name is required");
  const existing = await db.select({ code: locale.code }).from(locale).where(eq(locale.code, code)).limit(1);
  if (existing[0]) throw Errors.conflict(`Language "${code}" already exists`);
  const fallback = input.fallbackLocaleCode?.trim() || null;
  await assertFallback(db, code, fallback);
  const max = await db.select({ m: sql<number>`coalesce(max(${locale.sortIndex}), -1)` }).from(locale);
  await db.insert(locale).values({
    code,
    displayName,
    isDefault: false,
    enabled: true,
    fallbackLocaleCode: fallback,
    sortIndex: (max[0]?.m ?? -1) + 1,
  });
}

export async function updateLocale(
  db: Database,
  ctx: AccessContext,
  code: string,
  patch: { displayName?: string; fallbackLocaleCode?: string | null; enabled?: boolean; isDefault?: true },
): Promise<void> {
  requirePermission(ctx, "contenttype.manage");
  const row = (await db.select().from(locale).where(eq(locale.code, code)).limit(1))[0];
  if (!row) throw Errors.notFound("Language");
  if (patch.isDefault) {
    if (!row.enabled || patch.enabled === false) throw Errors.conflict("Enable this language before making it the default");
    // Exactly one default: clear the old one and set the new one together.
    await db.transaction(async (tx) => {
      await tx.update(locale).set({ isDefault: false }).where(eq(locale.isDefault, true));
      await tx.update(locale).set({ isDefault: true }).where(eq(locale.code, code));
    });
  }
  const updates: Partial<typeof locale.$inferInsert> = {};
  if (patch.displayName !== undefined) {
    const dn = patch.displayName.trim();
    if (!dn) throw Errors.badRequest("Display name is required");
    updates.displayName = dn;
  }
  if (patch.fallbackLocaleCode !== undefined) {
    const fallback = patch.fallbackLocaleCode?.trim() || null;
    await assertFallback(db, code, fallback);
    updates.fallbackLocaleCode = fallback;
  }
  if (patch.enabled !== undefined) {
    if (!patch.enabled && row.isDefault) throw Errors.conflict("Can’t disable the default language");
    updates.enabled = patch.enabled;
  }
  if (Object.keys(updates).length) await db.update(locale).set(updates).where(eq(locale.code, code));
  if (patch.isDefault || Object.keys(updates).length) announceDeliveryChange(db, null, "locale");
}

/** Permanently remove a locale. Blocked for the default and for locales that hold content. */
export async function deleteLocale(db: Database, ctx: AccessContext, code: string): Promise<void> {
  requirePermission(ctx, "contenttype.manage");
  const row = (await db.select().from(locale).where(eq(locale.code, code)).limit(1))[0];
  if (!row) throw Errors.notFound("Language");
  if (row.isDefault) throw Errors.conflict("Can’t delete the default language");
  const used = await db.select({ id: contentVersion.id }).from(contentVersion).where(eq(contentVersion.locale, code)).limit(1);
  if (used[0]) throw Errors.conflict("This language has content — disable it instead of deleting");
  await db.transaction(async (tx) => {
    // Drop dangling fallback pointers, then remove the locale itself.
    await tx.update(locale).set({ fallbackLocaleCode: null }).where(eq(locale.fallbackLocaleCode, code));
    await tx.delete(locale).where(eq(locale.code, code));
  });
  announceDeliveryChange(db, null, "locale");
}

/**
 * Walk a locale fallback chain (e.g. nb → en) from `code`, guarding against
 * cycles. Pure: callers load the locale rows however they like (delivery caches
 * them per request, this module queries fresh) so the walk itself can't drift.
 */
export function localeChainFrom(
  locales: { code: string; fallbackLocaleCode: string | null }[],
  code: string,
): string[] {
  const byCode = new Map(locales.map((l) => [l.code, l]));
  const chain: string[] = [];
  let cur: string | null = code;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    chain.push(cur);
    cur = byCode.get(cur)?.fallbackLocaleCode ?? null;
  }
  return chain;
}

/** The locale fallback chain (e.g. nb → en), mirroring delivery's localeChain. */
export async function localeFallbackChain(db: Database, loc: string): Promise<string[]> {
  return localeChainFrom(await db.select().from(locale), loc);
}
