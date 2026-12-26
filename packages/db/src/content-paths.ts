import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Database, Queryable, Transaction } from "./client.js";
import { localeFallbackChain, resolveDefaultLocale } from "./content-locales.js";
import { workingVersionFirst } from "./content-variants.js";
import { Errors } from "./errors.js";
import { contentItem, contentVersion } from "./schema.js";
import { type AccessContext, loadAuthorized } from "./scope.js";

/* ------------------------------ URL paths --------------------------------- */

/** Working slug for the editor's perspective (draft, else current published, else latest). */
export async function workingSlug(db: Queryable, documentId: string, loc: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));
  const row = rows.find((r) => r.status === "draft") ?? rows.find((r) => r.isCurrentPublished) ?? rows[0];
  return row?.slug ?? null;
}

/**
 * Like workingSlug, but mirrors delivery's per-node semantics: pick the FIRST
 * locale in the fallback chain that has any version of this document, then use
 * THAT variant's slug (null slug stays null — no skipping). Without the chain,
 * a nb page under an en-only parent was live on the site while the editor
 * claimed "No URL yet" (2026-06-07).
 */
function workingSlugAlongChain(
  docRows: Array<{ locale: string; status: string; isCurrentPublished: boolean; slug: string | null }>,
  chain: string[],
): string | null {
  for (const code of chain) {
    const rows = docRows.filter((r) => r.locale === code); // newest first
    if (!rows.length) continue;
    const row = rows.find((r) => r.status === "draft") ?? rows.find((r) => r.isCurrentPublished) ?? rows[0];
    return row?.slug ?? null;
  }
  return null;
}

/**
 * Resolve an OMITTED locale for a document-scoped operation (rule 5: safe
 * defaults). The static default ('en') silently FORKED a phantom variant when
 * an agent worked on a nb-only document and skipped the locale param
 * (2026-06-07: tags/publishDate landed in a near-empty en draft; the nb
 * article shipped without them). Resolution:
 *  - explicit locale → as given;
 *  - the site default locale, when the document has a variant there (or has
 *    no variants at all yet);
 *  - otherwise the document's SOLE locale;
 *  - otherwise (multiple locales, none the default) → self-teaching error.
 */
export async function resolveRequestedLocale(
  db: Database,
  documentId: string,
  requested?: string,
  ctx?: AccessContext,
): Promise<string> {
  if (requested) return requested;
  // Authorize BEFORE discovering the document's locales: the "it exists in:
  // nb, de" error below is otherwise an existence/locale oracle for documents
  // the caller cannot see. A caller that passes a locale authorizes in its own
  // read/write path, so only this discovery branch needs the gate.
  if (ctx) await loadAuthorized(db, ctx, documentId, "read");
  const rows = await db
    .selectDistinct({ locale: contentVersion.locale })
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId));
  const codes = rows.map((r) => r.locale);
  // The DOCUMENT'S OWN SITE decides the default, via resolveDefaultLocale — this
  // used to read only `locale.isDefault`, so on a site whose defaultLocale is `nb`
  // while the global default is still `en`, a locale-less MCP write resolved to `en`
  // and forked a phantom `en` branch. That is the 2026-06-07 incident this function
  // exists to prevent, reintroduced one level up. This is the resolver for EVERY MCP
  // write (apps/mcp/src/session.ts locFor), so it has to agree with the HTTP routes.
  const owner = await db
    .select({ siteId: contentItem.siteId })
    .from(contentItem)
    .where(eq(contentItem.documentId, documentId))
    .limit(1);
  const def = await resolveDefaultLocale(db, owner[0]?.siteId);
  if (codes.length === 0 || codes.includes(def)) return def;
  const [only] = codes;
  if (codes.length === 1 && only !== undefined) return only;
  throw Errors.badRequest(
    `This document has no '${def}' variant — it exists in: ${codes.join(", ")}. ` +
      `Pass locale explicitly (e.g. locale: "${codes[0]}") so the write doesn't fork a new language branch by accident.`,
  );
}

/**
 * Hierarchical URL for a page built from the chain of ancestor slugs (root→leaf),
 * e.g. /home/about/team. Pages only; returns null for blocks/globals. Cycle-safe.
 */
export async function computePath(db: Database, documentId: string, loc: string): Promise<string | null> {
  // The locale chain and the ancestor chain at once, then every slug the walk
  // can need in one query: three queries whatever the depth (it was two per
  // ancestor, and this runs for every editor load and publish).
  const [chain, items] = await Promise.all([
    localeFallbackChain(db, loc),
    db.execute<{ document_id: string; kind: string; parent_id: string | null }>(sql`
      WITH RECURSIVE up AS (
        SELECT document_id, kind, parent_id FROM content_item WHERE document_id = ${documentId}
        UNION
        SELECT c.document_id, c.kind, c.parent_id FROM content_item c JOIN up ON c.document_id = up.parent_id
      ) SELECT document_id, kind, parent_id FROM up`),
  ]);
  const byId = new Map(items.map((r) => [r.document_id, r]));
  const versions = items.length && chain.length
    ? await db
        .select({ documentId: contentVersion.documentId, locale: contentVersion.locale, status: contentVersion.status, isCurrentPublished: contentVersion.isCurrentPublished, slug: contentVersion.slug })
        .from(contentVersion)
        .where(and(inArray(contentVersion.documentId, [...byId.keys()]), inArray(contentVersion.locale, chain)))
        .orderBy(desc(contentVersion.versionNumber))
    : [];
  const segments: string[] = [];
  const guard = new Set<string>();
  let cur: string | null = documentId;
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const item = byId.get(cur);
    if (!item || item.kind !== "page") return null;
    // Resolve each segment along the locale fallback chain — PARITY with
    // delivery's urlPathOf. A nb page under an en-only parent has a real URL.
    const slug = workingSlugAlongChain(versions.filter((v) => v.documentId === cur), chain);
    // No slug → NO URL (null), matching delivery's urlPathOf. Skipping the
    // segment instead made a slugless child claim its PARENT's path — a fresh
    // draft post "previewed" as the blog list page.
    if (!slug) return null;
    segments.unshift(slug);
    cur = item.parent_id;
  }
  return `/${segments.join("/")}`;
}

/**
 * The URL segments the page siblings under `parentId` hold in `loc` — each one's
 * working slug (draft, else current published, else latest) — excluding
 * `documentId` itself. One query, whatever the sibling count.
 */
export async function siblingSlugs(
  db: Queryable,
  documentId: string,
  parentId: string | null,
  loc: string,
  knownSiteId?: string,
): Promise<Set<string>> {
  // Scope siblings to the document's own site so two sites can each own a root
  // "/about" (slug uniqueness is per-site + per-parent + locale). For non-root
  // pages this is implied (siblings share a parent → a site); it matters for
  // roots (parentId === null), which would otherwise collide across sites.
  // knownSiteId lets createContent pass the site directly — its content_item row
  // isn't committed on this connection yet, so the self-lookup would miss it.
  let siteId = knownSiteId;
  if (!siteId) {
    const own = await db
      .select({ siteId: contentItem.siteId })
      .from(contentItem)
      .where(eq(contentItem.documentId, documentId))
      .limit(1);
    siteId = own[0]?.siteId;
  }
  const rows = await db
    .selectDistinctOn([contentVersion.documentId], { slug: contentVersion.slug })
    .from(contentVersion)
    .innerJoin(contentItem, eq(contentItem.documentId, contentVersion.documentId))
    .where(
      and(
        parentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, parentId),
        eq(contentItem.kind, "page"),
        isNull(contentItem.deletedAt),
        siteId ? eq(contentItem.siteId, siteId) : undefined,
        ne(contentItem.documentId, documentId),
        eq(contentVersion.locale, loc),
      ),
    )
    .orderBy(contentVersion.documentId, ...workingVersionFirst);
  // A sibling's LIVE segment is taken too, even when its draft has moved on:
  // it still serves that URL until the draft is published.
  const live = await db
    .select({ slug: contentVersion.slug })
    .from(contentVersion)
    .innerJoin(contentItem, eq(contentItem.documentId, contentVersion.documentId))
    .where(
      and(
        parentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, parentId),
        eq(contentItem.kind, "page"),
        isNull(contentItem.deletedAt),
        siteId ? eq(contentItem.siteId, siteId) : undefined,
        ne(contentItem.documentId, documentId),
        eq(contentVersion.locale, loc),
        eq(contentVersion.isCurrentPublished, true),
      ),
    );
  return new Set([...rows, ...live].map((r) => r.slug).filter((slug): slug is string => slug != null));
}

/** True when a page sibling (same parent + locale) already uses this segment. */
export async function slugTakenBySibling(
  db: Queryable,
  documentId: string,
  parentId: string | null,
  loc: string,
  slug: string,
  knownSiteId?: string,
): Promise<boolean> {
  return (await siblingSlugs(db, documentId, parentId, loc, knownSiteId)).has(slug);
}

/** Reject a URL segment already used by a page sibling (same parent + locale). */
export async function assertSlugUnique(
  db: Queryable,
  documentId: string,
  parentId: string | null,
  loc: string,
  slug: string,
): Promise<void> {
  if (await slugTakenBySibling(db, documentId, parentId, loc, slug)) {
    throw Errors.conflict(`Another page already uses the URL segment "${slug}" here`);
  }
}

/**
 * Serialize sibling-slug allocation for one (site, parent, locale) within `tx`
 * (xact-scoped advisory lock, released on commit/rollback). EVERY path that
 * writes a page's URL segment — create, save, restore, publish, move — checks
 * AND writes under this lock; a check outside it is a TOCTOU that lets two
 * concurrent writers commit the same segment (slug-race.test.ts).
 */
export async function lockSiblingSlugs(tx: Transaction, siteId: string, parentId: string | null, loc: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`slug:${siteId}:${parentId ?? "root"}:${loc}`}))`);
}

/** A transaction holding the sibling-slug lock for `item`'s slot. Blocks and
 *  globals have no URL segment, so for them it is a plain transaction. */
export async function withSiblingSlugLock<T>(
  db: Database,
  item: { kind: string; siteId: string; parentId: string | null },
  loc: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    if (item.kind === "page") await lockSiblingSlugs(tx, item.siteId, item.parentId, loc);
    return fn(tx);
  });
}

/** Kebab-case URL segment derived from a page name ("Hobby Projects" → "hobby-projects"). */
export function slugify(name: string): string | null {
  const s = name
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/å/g, "a")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics (é → e)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") // [^a-z0-9]+ already collapsed every run to one "-"
    .slice(0, 80)
    .replace(/-$/, "");
  return s || null;
}

/**
 * Auto-derive a unique URL segment from the page name (CMS-12 style): pages
 * get an address by default, agents/editors never have to remember the slug,
 * and a sibling collision quietly suffixes (-2, -3, …) instead of erroring.
 * Renames never touch an EXISTING slug (URL stability) — this only fills null.
 */
export async function autoSlug(
  db: Queryable,
  documentId: string,
  parentId: string | null,
  loc: string,
  name: string,
  knownSiteId?: string,
): Promise<string | null> {
  const base = slugify(name);
  if (!base) return null;
  const taken = await siblingSlugs(db, documentId, parentId, loc, knownSiteId);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${documentId.slice(0, 6).toLowerCase()}`;
}
