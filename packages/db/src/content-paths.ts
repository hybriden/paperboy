import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Database, Queryable, Transaction } from "./client.js";
import { localeFallbackChain, resolveDefaultLocale } from "./content-locales.js";
import { workingVersionFirst } from "./content-variants.js";
import { Errors } from "./errors.js";
import { contentItem, contentVersion } from "./schema.js";
import { type AccessContext, loadAuthorized } from "./scope.js";

export async function workingSlug(db: Queryable, documentId: string, loc: string): Promise<string | null> {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));
  const row = rows.find((r) => r.status === "draft") ?? rows.find((r) => r.isCurrentPublished) ?? rows[0];
  return row?.slug ?? null;
}

function workingSlugAlongChain(
  docRows: Array<{ locale: string; status: string; isCurrentPublished: boolean; slug: string | null }>,
  chain: string[],
): string | null {
  for (const code of chain) {
    const rows = docRows.filter((r) => r.locale === code);
    if (!rows.length) continue;
    const row = rows.find((r) => r.status === "draft") ?? rows.find((r) => r.isCurrentPublished) ?? rows[0];
    return row?.slug ?? null;
  }
  return null;
}

export async function resolveRequestedLocale(
  db: Database,
  documentId: string,
  requested?: string,
  ctx?: AccessContext,
): Promise<string> {
  if (requested) return requested;
  // Why: Authorize before looking up locales: the error below would otherwise reveal documents the caller cannot see.
  if (ctx) await loadAuthorized(db, ctx, documentId, "read");
  const rows = await db
    .selectDistinct({ locale: contentVersion.locale })
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId));
  const codes = rows.map((r) => r.locale);
  // Why: The document's own site decides: using the global default created phantom variants on sites with another default locale.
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

export async function computePath(db: Database, documentId: string, loc: string): Promise<string | null> {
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
    const slug = workingSlugAlongChain(versions.filter((v) => v.documentId === cur), chain);
    // Why: No slug means no URL, as in delivery: skipping the segment made a page without a slug claim its parent's path.
    if (!slug) return null;
    segments.unshift(slug);
    cur = item.parent_id;
  }
  return `/${segments.join("/")}`;
}

export async function siblingSlugs(
  db: Queryable,
  documentId: string,
  parentId: string | null,
  loc: string,
  knownSiteId?: string,
): Promise<Set<string>> {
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
  // Why: A sibling's live segment is taken even when its draft has another, since it serves that URL until the draft is published.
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

// Why: Check and write the URL segment under this lock, or two concurrent writers can commit the same one.
export async function lockSiblingSlugs(tx: Transaction, siteId: string, parentId: string | null, loc: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`slug:${siteId}:${parentId ?? "root"}:${loc}`}))`);
}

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

export function slugify(name: string): string | null {
  const s = name
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/å/g, "a")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80)
    .replace(/-$/, "");
  return s || null;
}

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
