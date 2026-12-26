import { dateSortKey, type DeliveryContent, type FieldDef, pageDates, scalarToString, sortByRule } from "@paperboy/shared";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import {
  DeliveryCtx,
  MAX_POPULATE_DEPTH,
  type Perspective,
  primeReferences,
  resolveContent,
  selectableData,
  variantRow,
  type VersionRow,
} from "./delivery-resolve.js";
import { Errors } from "./errors.js";
import { isRecord } from "./narrow.js";
import { contentItem, contentVersion, site } from "./schema.js";

function clampDepth(populate: number | undefined): number {
  if (!populate || populate < 0) return 0;
  return Math.min(populate, MAX_POPULATE_DEPTH);
}

export async function deliveryGetById(
  db: Database,
  perspective: Perspective,
  siteId: string,
  documentId: string,
  loc: string,
  populate?: number,
): Promise<DeliveryContent | null> {
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  return resolveContent(ctx, perspective, documentId, loc, clampDepth(populate));
}

export async function deliveryGetBySlug(
  db: Database,
  perspective: Perspective,
  siteId: string,
  slug: string,
  loc: string,
  populate?: number,
): Promise<DeliveryContent | null> {
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  const rows = await db
    .select({ documentId: contentVersion.documentId })
    .from(contentVersion)
    .innerJoin(contentItem, eq(contentItem.documentId, contentVersion.documentId))
    .where(
      and(
        eq(contentVersion.slug, slug),
        eq(contentVersion.locale, loc),
        isNull(contentItem.deletedAt),
        eq(contentItem.siteId, siteId),
      ),
    );
  for (const r of rows) {
    const resolved = await resolveContent(ctx, perspective, r.documentId, loc, clampDepth(populate));
    if (!resolved) continue;
    // Why: Answering for a slug the delivered version does not have would reveal unreleased URLs and keep old ones alive.
    if (resolved.slug === slug) return resolved;
  }
  return null;
}

// Why: Refused past this limit, not cut short: a silent default would truncate lists in deployed frontends.
export const MAX_LIST_ITEMS = 500;

export interface DeliveryListOptions {
  limit?: number;
  offset?: number;
  sort?: string;
  filter?: Record<string, string>;
}

function searchQuerySql(localeExpr: SQL, words: string, prefix: string | null): SQL {
  const cfg = sql`pb_search_config(${localeExpr})`;
  const ws = sql`websearch_to_tsquery(${cfg}, ${words})`;
  if (!prefix) return ws;
  const p = `${prefix}:*`;
  return sql`(${ws} && (to_tsquery(${cfg}, ${p}) || to_tsquery('simple', ${p})))`;
}

function collectStrings(v: unknown, acc: string[]): void {
  if (v == null) return;
  if (typeof v === "string") acc.push(v);
  else if (typeof v === "number" || typeof v === "boolean") acc.push(String(v));
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, acc);
  else if (isRecord(v)) for (const x of Object.values(v)) collectStrings(x, acc);
}

interface ListCandidate {
  documentId: string;
  type: string;
  createdAt: Date;
  row: VersionRow;
}

// Why: Filtering or sorting by a private field would reveal its value, so such a key is ignored without a signal.
async function publicFieldsPerType(ctx: DeliveryCtx, types: Set<string>): Promise<Map<string, Map<string, FieldDef>>> {
  const byType = new Map<string, Map<string, FieldDef>>();
  for (const t of types) {
    const def = await ctx.type(t);
    byType.set(t, new Map((def?.fields ?? []).filter((f) => f.delivery === "public").map((f) => [f.name, f])));
  }
  return byType;
}

function filterValueOf(row: VersionRow, field: string): unknown {
  if (field === "name") return row.name;
  return field === "slug" ? row.slug : row.data[field];
}

function matchesFilter({ row, type }: ListCandidate, filter: Record<string, string>, publicFields: Map<string, Map<string, FieldDef>>): boolean {
  for (const [field, want] of Object.entries(filter)) {
    if (field !== "name" && field !== "slug" && !publicFields.get(type)?.has(field)) continue;
    const have = filterValueOf(row, field);
    const ok = Array.isArray(have) ? have.map(scalarToString).includes(want) : scalarToString(have) === want;
    if (!ok) return false;
  }
  return true;
}

function listSortKey({ row, type, createdAt }: ListCandidate, key: string, publicFields: Map<string, Map<string, FieldDef>>): unknown {
  if (key === "name") return row.name;
  if (key === "createdAt") return createdAt.getTime();
  const fields = publicFields.get(type);
  if (key === "publishedAt" || key === "modifiedAt") {
    return dateSortKey(pageDates([...(fields?.values() ?? [])], row.data, { createdAt, firstPublishedAt: row.firstPublishedAt, publishedAt: row.publishedAt })[key]);
  }
  if (!key.startsWith("data.")) return null;
  const field = key.slice(5);
  return fields?.has(field) ? row.data[field] : null;
}

async function parentSortRule(db: Database, siteId: string, parentId: string): Promise<string | undefined> {
  const rows = await db
    .select({ cs: contentItem.childSort })
    .from(contentItem)
    .where(and(eq(contentItem.documentId, parentId), eq(contentItem.siteId, siteId)))
    .limit(1);
  const rule = rows[0]?.cs;
  return rule === "manual" ? undefined : rule;
}

export async function deliveryList(
  db: Database,
  perspective: Perspective,
  siteId: string,
  typeName: string | undefined,
  loc: string,
  populate?: number,
  parentId?: string,
  opts: DeliveryListOptions = {},
): Promise<{ items: DeliveryContent[]; total: number }> {
  if (!typeName && !parentId) return { items: [], total: 0 };
  const ctx = new DeliveryCtx(db, siteId);
  const conds = [isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId)];
  if (typeName) conds.push(eq(contentItem.type, typeName));
  if (parentId) conds.push(eq(contentItem.parentId, parentId));
  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type, createdAt: contentItem.createdAt })
    .from(contentItem)
    .where(and(...conds))
    .orderBy(asc(contentItem.sortIndex), asc(contentItem.id));
  await ctx.primeVersions(items.map((i) => i.documentId), perspective);

  const candidates: ListCandidate[] = [];
  for (const it of items) {
    const variant = await variantRow(ctx, perspective, it.documentId, loc);
    if (variant) candidates.push({ documentId: it.documentId, type: it.type, createdAt: it.createdAt, row: variant.row });
  }

  const publicFields = await publicFieldsPerType(ctx, new Set(candidates.map((c) => c.type)));
  const { filter } = opts;
  let filtered = filter ? candidates.filter((c) => matchesFilter(c, filter, publicFields)) : candidates;

  const effectiveSort = opts.sort || (parentId ? await parentSortRule(db, siteId, parentId) : undefined);
  if (effectiveSort) {
    filtered = sortByRule(filtered, effectiveSort, (candidate, key) => listSortKey(candidate, key, publicFields));
  }

  const total = filtered.length;
  const offset = Math.max(0, opts.offset ?? 0);
  const page = opts.limit != null ? filtered.slice(offset, offset + opts.limit) : filtered.slice(offset);
  if (page.length > MAX_LIST_ITEMS) {
    throw Errors.badRequest(
      `This list has ${total} items, more than the ${MAX_LIST_ITEMS} one request may resolve. ` +
        `Paginate: pass limit (at most ${MAX_LIST_ITEMS}) and offset — every page reports the full total (and X-Total-Count).`,
    );
  }

  const out: DeliveryContent[] = [];
  for (const it of page) {
    const resolved = await resolveContent(
      ctx,
      perspective,
      it.documentId,
      loc,
      clampDepth(populate),
    );
    if (resolved) out.push(resolved);
  }
  return { items: out, total };
}

interface SearchQuery {
  positive: string;
  head: string[];
  prefix: string | null;
}

function parseSearchQuery(query: string): SearchQuery | null {
  const q = query.trim();

  const words = q.split(/\s+/).filter(Boolean);
  const last = words.at(-1);
  if (last === undefined) return null;
  const plain = /^[\p{L}\p{N}]+$/u.test(last) && last.toLowerCase() !== "or";
  const prefix = plain && (q.match(/"/g) ?? []).length % 2 === 0 && words.at(-2)?.toLowerCase() !== "or" ? last : null;
  const head = prefix ? words.slice(0, -1) : words;

  // Why: The index holds private text too, so a negated word in the SQL would reveal whether a private field contains it.
  const positive = head.filter((w) => !w.startsWith("-")).join(" ");
  return positive || prefix ? { positive, head, prefix } : null;
}

export async function deliverySearch(
  db: Database,
  perspective: Perspective,
  siteId: string,
  query: string,
  loc: string,
  typeName?: string,
  limit = 20,
): Promise<{ items: DeliveryContent[]; total: number }> {
  const parsed = parseSearchQuery(query);
  if (!parsed) return { items: [], total: 0 };
  const { positive, head, prefix } = parsed;
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  const chain = await ctx.localeChain(loc, perspective);
  const max = Math.min(Math.max(limit, 1), 100);
  // Why: The index covers private text, so hits are checked again on public text; an inlined to_tsvector would not use the index.
  const matches = chain.map((c) => [c, searchQuerySql(sql`${c}`, positive, prefix)] as const);
  const rows = await db.execute<{ id: string; rank: number }>(sql`
    SELECT v.document_id AS id,
           MAX(ts_rank(v.fts, CASE v.locale ${sql.join(matches.map(([c, tsq]) => sql`WHEN ${c} THEN ${tsq}`), sql` `)} END)) AS rank
    FROM content_version v
    JOIN content_item i ON i.document_id = v.document_id AND i.deleted_at IS NULL AND i.site_id = ${siteId}
    WHERE v.fts @@ (${sql.join(matches.map(([, tsq]) => tsq), sql` || `)})
      AND (${sql.join(matches.map(([c, tsq]) => sql`(v.locale = ${c} AND v.fts @@ ${tsq})`), sql` OR `)})
      AND ${perspective === "published" ? sql`v.is_current_published` : sql`(v.status = 'draft' OR v.is_current_published)`}
      ${typeName ? sql`AND i.type = ${typeName}` : sql`AND i.kind = 'page'`}
    GROUP BY v.document_id
    ORDER BY rank DESC
    LIMIT ${max * 5}
  `);
  await ctx.primeAncestors(rows.map((r) => r.id), perspective);
  const roots: Array<[string, Record<string, unknown>]> = [];
  for (const r of rows) {
    const it = ctx.items.get(r.id);
    if (!it) continue;
    for (const data of await selectableData(ctx, r.id, perspective)) roots.push([it.type, data]);
  }
  await primeReferences(ctx, perspective, roots, 0);
  const out: DeliveryContent[] = [];
  for (let i = 0; i < rows.length && out.length < max; i += max) {
    const batch: DeliveryContent[] = [];
    for (const r of rows.slice(i, i + max)) {
      const resolved = await resolveContent(ctx, perspective, r.id, loc, 0);
      if (resolved) batch.push(resolved);
    }
    const keep = await matchPublicText(db, batch, head.join(" "), prefix);
    for (const [j, item] of batch.entries()) if (keep.has(j) && out.length < max) out.push(item);
  }
  return { items: out, total: out.length };
}

async function matchPublicText(db: Database, items: DeliveryContent[], words: string, prefix: string | null): Promise<Set<number>> {
  if (!items.length) return new Set();
  const texts = items.map((it, i) => {
    const parts: string[] = [];
    collectStrings(it.data, parts);
    if (it.seo) collectStrings(it.seo, parts);
    return { i, l: it.locale, n: it.name, t: parts.join(" ") };
  });
  const hits = await db.execute<{ i: number }>(sql`
    SELECT (e->>'i')::int AS i
    FROM jsonb_array_elements(${JSON.stringify(texts)}::jsonb) e
    WHERE pb_search_vector(e->>'l', e->>'n', e->>'t') @@ ${searchQuerySql(sql`e->>'l'`, words, prefix)}
  `);
  return new Set(hits.map((h) => h.i));
}

export async function deliveryGetByPath(
  db: Database,
  perspective: Perspective,
  siteId: string,
  segments: string[],
  loc: string,
  populate?: number,
): Promise<DeliveryContent | null> {
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  const cleaned = segments.filter((s) => s.length > 0);
  if (cleaned.length === 0) return null;

  let parentId: string | null = null;
  let currentDoc: string | null = null;
  for (const segment of cleaned) {
    const level = and(
      parentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, parentId),
      eq(contentItem.kind, "page"),
      isNull(contentItem.deletedAt),
      eq(contentItem.siteId, siteId),
    );
    const [children, levelVersions] = await Promise.all([
      db
        .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
        .from(contentItem)
        .where(level)
        .orderBy(asc(contentItem.sortIndex), asc(contentItem.id)),
      ctx.selectableVersions(db.select({ id: contentItem.documentId }).from(contentItem).where(level), perspective),
    ]);

    for (const c of children) if (!ctx.items.has(c.documentId)) ctx.items.set(c.documentId, { type: c.type, kind: c.kind, parentId: c.parentId });
    ctx.cacheVersions(children.map((c) => c.documentId), levelVersions, perspective);
    let matched: string | null = null;
    for (const child of children) {
      const found = await variantRow(ctx, perspective, child.documentId, loc);
      if (found && found.row.slug === segment) {
        matched = child.documentId;
        break;
      }
    }
    if (!matched) return null;
    currentDoc = matched;
    parentId = matched;
  }

  return currentDoc ? resolveContent(ctx, perspective, currentDoc, loc, clampDepth(populate)) : null;
}

export async function deliveryStartPage(
  db: Database,
  perspective: Perspective,
  siteId: string,
  loc: string,
  populate?: number,
): Promise<DeliveryContent | null> {
  const rows = await db.select({ id: site.startPageId }).from(site).where(eq(site.id, siteId)).limit(1);
  const id = rows[0]?.id;
  if (!id) return null;
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  return resolveContent(ctx, perspective, id, loc, clampDepth(populate));
}

export async function deliveryGlobal(
  db: Database,
  perspective: Perspective,
  siteId: string,
  typeName: string,
  loc: string,
): Promise<DeliveryContent | null> {
  const ctx = new DeliveryCtx(db, siteId).warm(perspective, { page: false });
  const ofType = and(eq(contentItem.type, typeName), eq(contentItem.kind, "global"), isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId));
  const [items, versions] = await Promise.all([
    db
      .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
      .from(contentItem)
      .where(ofType)
      .orderBy(asc(contentItem.id))
      .limit(1),
    ctx.selectableVersions(db.select({ id: contentItem.documentId }).from(contentItem).where(ofType), perspective),
  ]);
  if (!items[0]) return null;
  const { documentId, ...item } = items[0];
  ctx.items.set(documentId, item);
  ctx.cacheVersions([documentId], versions, perspective);
  return resolveContent(ctx, perspective, documentId, loc, 1);
}

export { publishWindowOpen, resolveContent, type Perspective } from "./delivery-resolve.js";
export { deliveryPages, publishedPagePaths } from "./delivery-pages.js";
