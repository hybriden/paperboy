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

/* ------------------------------ public API -------------------------------- */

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
  // Find candidate variants by slug, then re-resolve via the chokepoint so the
  // perspective filter (not the slug lookup) decides visibility.
  //
  // Joined to content_item so the candidate scan is site-partitioned and skips
  // trashed documents, like every other broad delivery scan.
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
    // The candidate scan matches ANY version row carrying this slug — drafts and
    // superseded history included — but the chokepoint resolves the DOCUMENT, so
    // what comes back is whatever version this perspective selects. Its slug can
    // therefore be a DIFFERENT one, and answering 200 for a slug the delivered
    // version doesn't have is two bugs at once:
    //
    //   * an existence oracle over unreleased URLs — renaming a draft to
    //     `secret-campaign-2027` made that slug answer 200 (with the published
    //     content) while an invented slug answered 404, under the PUBLIC key;
    //   * every slug a page ever had kept answering forever, so a rename left
    //     permanent duplicate content at the old URL.
    //
    // Requiring the match means the perspective decides the URL space too.
    if (resolved.slug === slug) return resolved;
  }
  return null;
}

/** Hard ceiling on what ONE list request may resolve (each item costs its populate
 *  graph plus an SEO block). Not a default page size — a silent default would
 *  truncate deployed frontends; past the cap the request is refused with the recipe. */
export const MAX_LIST_ITEMS = 500;

/** List query options: pagination, sorting and simple field filters. */
export interface DeliveryListOptions {
  /** Page size. Omitted = all items (back-compat). */
  limit?: number;
  offset?: number;
  /**
   * Sort key: `name`, `createdAt`, `publishedAt`, `modifiedAt` (see pageDates),
   * or `data.<field>`; prefix `-` for
   * descending. Omitted = tree order (sortIndex). Sorting reads the SAME
   * perspective-selected version row the chokepoint would deliver.
   */
  sort?: string;
  /** Equality filters on data fields, e.g. { author: "Jane" }. Arrays match by inclusion. */
  filter?: Record<string, string>;
}

/**
 * A search query as tsquery SQL for the language `localeExpr` names (migration
 * 0038's pb_search_config): `words` in websearch syntax, stemmed, AND the
 * typed-so-far `prefix` matched as the start of a stemmed or plain word.
 */
function searchQuerySql(localeExpr: SQL, words: string, prefix: string | null): SQL {
  const cfg = sql`pb_search_config(${localeExpr})`;
  const ws = sql`websearch_to_tsquery(${cfg}, ${words})`;
  if (!prefix) return ws;
  const p = `${prefix}:*`;
  return sql`(${ws} && (to_tsquery(${cfg}, ${p}) || to_tsquery('simple', ${p})))`;
}

/** Flatten every string/number/boolean leaf of a (public) value into acc. */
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

// Field-visibility gate: filter/sort may only reference PUBLIC fields (plus the
// intrinsic name/slug/createdAt). Otherwise a public consumer could filter or
// sort by a delivery:"private" field and read the (sanitized) result set as an
// inference oracle over the hidden value. A non-public key is IGNORED (not
// rejected) so it gives no signal — same outcome as an unknown field. Resolved
// per ITEM type (a parentId-only listing can hold mixed types): a field private
// on one type contributes no key/constraint for that item even if it is public
// on a sibling's type. (H1 + M1.)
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
    if (field !== "name" && field !== "slug" && !publicFields.get(type)?.has(field)) continue; // private/unknown key: no constraint, no oracle
    const have = filterValueOf(row, field);
    const ok = Array.isArray(have) ? have.map(scalarToString).includes(want) : scalarToString(have) === want;
    if (!ok) return false;
  }
  return true;
}

function listSortKey({ row, type, createdAt }: ListCandidate, key: string, publicFields: Map<string, Map<string, FieldDef>>): unknown {
  if (key === "name") return row.name;
// The document's creation, as the admin tree orders it (not the version's).
  if (key === "createdAt") return createdAt.getTime();
  const fields = publicFields.get(type);
  if (key === "publishedAt" || key === "modifiedAt") {
    // Only public fields may stand in for the system date (no oracle).
    return dateSortKey(pageDates([...(fields?.values() ?? [])], row.data, { createdAt, firstPublishedAt: row.firstPublishedAt, publishedAt: row.publishedAt })[key]);
  }
  if (!key.startsWith("data.")) return null;
  const field = key.slice(5);
  return fields?.has(field) ? row.data[field] : null;
}

// Default order: the container's declared childSort, when listing a page's
// children without an explicit sort (an explicit ?sort= always wins). The
// same rule orders the admin tree, so editors and readers see one sequence.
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
  if (!typeName && !parentId) return { items: [], total: 0 }; // unbounded "everything" listing is not a thing
  const ctx = new DeliveryCtx(db, siteId);
  // Optional hierarchy filter (a ListPage / teaser ListBlock listing a page's
  // children — with parentId the type may be omitted to list children of any
  // type). Visibility still comes from resolveContent — same chokepoint rules.
  const conds = [isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId)];
  if (typeName) conds.push(eq(contentItem.type, typeName));
  if (parentId) conds.push(eq(contentItem.parentId, parentId));
  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type, createdAt: contentItem.createdAt })
    .from(contentItem)
    .where(and(...conds))
    .orderBy(asc(contentItem.sortIndex), asc(contentItem.id));
  await ctx.primeVersions(items.map((i) => i.documentId), perspective); // one query, not N

  // Visibility, filtering and sorting all read the CHOKEPOINT's own version
  // selection (variantRow: perspective + publish window + locale fallback) —
  // never a parallel query path — so a draft can't influence public ordering.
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
    // Missing/gated keys stay last regardless of direction; equal keys keep tree
    // order — so an all-private or unknown sort key degrades to the tree order,
    // exactly as if the key had been ignored.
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

  // Only the requested page pays the full resolve cost (populate graph etc.).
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

  // The last word also matches as a prefix (search as you type) when it is a
  // plain word: not negated, not inside a quoted phrase, not an `or`.
  const words = q.split(/\s+/).filter(Boolean);
  const last = words.at(-1);
  if (last === undefined) return null;
  const plain = /^[\p{L}\p{N}]+$/u.test(last) && last.toLowerCase() !== "or";
  const prefix = plain && (q.match(/"/g) ?? []).length % 2 === 0 && words.at(-2)?.toLowerCase() !== "or" ? last : null;
  const head = prefix ? words.slice(0, -1) : words;

  // NEGATION IS A PUBLIC-TEXT OPERATION and must never reach the SQL prefilter:
  // `v.fts` indexes the whole `data` JSONB, private fields included, and a
  // `-term` the SQL honours turns the public key into a word-membership oracle
  // over private text (`?q=Kiwifruit -bluewhale → []` ⇒ "bluewhale" is in the
  // private field). The whole query, negations included, is decided on the
  // SANITIZED PUBLIC text below, so a private match can neither include nor
  // exclude a document.
  const positive = head.filter((w) => !w.startsWith("-")).join(" ");
  // A query of only negations has nothing to match on; refusing it beats letting
  // the bare exclusion run against private text.
  return positive || prefix ? { positive, head, prefix } : null;
}

/**
 * Public full-text search over delivered content. The tsquery prefilter ONLY
 * narrows candidates — and only ever scans the version rows this perspective
 * may see (published: current-published rows; preview: drafts too), so draft
 * text can't leak into public results even as a match signal. Every hit is
 * then re-resolved through the chokepoint.
 */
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
  // The SQL prefilter scans the WHOLE version row (incl. delivery:"private" field
  // text), so it only OVER-approximates the candidate set for ranking. We widen
  // the window and then re-check each candidate against its SANITIZED PUBLIC text
  // below, dropping any hit that matched ONLY on a private field — otherwise the
  // hit/no-hit signal is a content-presence oracle over private data (M2).
  // Matches against the STORED tsvector column + its GIN index (0018; stemmed per
  // locale since 0038). Each locale in the chain is queried in its own language,
  // as its rows were indexed; the first predicate ORs them into one tsquery the
  // index can answer, the second pairs each with its locale. Don't inline
  // to_tsvector(...) here or the index stops being used. Without a type only pages come back: a shared block or a
  // global has no URL to link a result to.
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
  // Every candidate, its ancestors (for urlPath) and their versions in two
  // round trips, not two per candidate as each resolves below.
  await ctx.primeAncestors(rows.map((r) => r.id), perspective);
  // ...and what they all point at, in one more (their selectable rows walked
  // without variantRow, which would move ctx.maxCv and so each hit's cv).
  const roots: Array<[string, Record<string, unknown>]> = [];
  for (const r of rows) {
    const it = ctx.items.get(r.id);
    if (!it) continue;
    for (const data of await selectableData(ctx, r.id, perspective)) roots.push([it.type, data]);
  }
  await primeReferences(ctx, perspective, roots, 0);
  const out: DeliveryContent[] = [];
  for (let i = 0; i < rows.length && out.length < max; i += max) {
    // Chokepoint re-validates (publish window, perspective, locale fallback) and
    // returns PUBLIC fields only.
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

/**
 * Which items the query matches on their PUBLIC text alone (name, delivered
 * data, seo), through the same pb_search_vector the index is built with, in the
 * language of the variant each was delivered in. One round trip per batch.
 */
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

/**
 * Resolve a hierarchical URL path (e.g. ["about","team"]) to a page by walking
 * the page tree. CRITICAL: every ancestor is resolved through the same
 * `perspective` + locale, so a draft-only ancestor is unreachable under the
 * public key (no-leak survives path-walking) and locales never cross mid-path.
 * Pages only. Cycle/depth-safe (bounded by segment count + child fan-out).
 */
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

  // Candidate set starts at top-level pages; descends into children per segment.
  let parentId: string | null = null;
  let currentDoc: string | null = null;
  for (const segment of cleaned) {
    const level = and(
      parentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, parentId),
      eq(contentItem.kind, "page"),
      isNull(contentItem.deletedAt),
      eq(contentItem.siteId, siteId), // multisite: only this site's pages match the path
    );
    // The level and its versions in ONE round trip (the versions by subquery).
    const [children, levelVersions] = await Promise.all([
      db
        .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
        .from(contentItem)
        .where(level)
        .orderBy(asc(contentItem.sortIndex), asc(contentItem.id)),
      ctx.selectableVersions(db.select({ id: contentItem.documentId }).from(contentItem).where(level), perspective),
    ]);

    // Same filter as ctx.item(), so the matched chain is already known when the
    // page resolves (no second lookup of the document or its ancestors).
    for (const c of children) if (!ctx.items.has(c.documentId)) ctx.items.set(c.documentId, { type: c.type, kind: c.kind, parentId: c.parentId });
    ctx.cacheVersions(children.map((c) => c.documentId), levelVersions, perspective);
    let matched: string | null = null;
    for (const child of children) {
      // Resolve through the perspective chokepoint — draft-only children are
      // invisible under the public key, and the slug is read in this locale.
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

/**
 * Resolve the configured START PAGE (the page served at "/"). Reads the
 * `startPage` site setting and resolves it through the same perspective
 * chokepoint, so an unpublished start page is invisible under the public key.
 * Returns null if unset or not visible in this perspective.
 */
export async function deliveryStartPage(
  db: Database,
  perspective: Perspective,
  siteId: string,
  loc: string,
  populate?: number,
): Promise<DeliveryContent | null> {
  // Per-site start page (migration 0013): the page served at "/" for THIS site.
  const rows = await db.select({ id: site.startPageId }).from(site).where(eq(site.id, siteId)).limit(1);
  const id = rows[0]?.id;
  if (!id) return null;
  const ctx = new DeliveryCtx(db, siteId).warm(perspective);
  return resolveContent(ctx, perspective, id, loc, clampDepth(populate));
}

/** Fetch a singleton global by type (deterministic, kind-constrained). */
export async function deliveryGlobal(
  db: Database,
  perspective: Perspective,
  siteId: string,
  typeName: string,
  loc: string,
): Promise<DeliveryContent | null> {
  const ctx = new DeliveryCtx(db, siteId).warm(perspective, { page: false });
  const ofType = and(eq(contentItem.type, typeName), eq(contentItem.kind, "global"), isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId));
  // The global and its versions in ONE round trip (the versions by subquery).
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
  ctx.items.set(documentId, item); // same filter as ctx.item()
  ctx.cacheVersions([documentId], versions, perspective);
  return resolveContent(ctx, perspective, documentId, loc, 1);
}

export { publishWindowOpen, resolveContent, type Perspective } from "./delivery-resolve.js";
export { deliveryPages, publishedPagePaths } from "./delivery-pages.js";
