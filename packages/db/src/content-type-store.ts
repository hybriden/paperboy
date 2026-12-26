import { type ContentTypeDef, parseStoredContentTypeDef, toStoredDefinition, withSeoGroup } from "@paperboy/shared";
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { Database, Queryable } from "./client.js";
import { Errors } from "./errors.js";
import { contentItem, contentType, site } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { announceDeliveryChange } from "./webhooks.js";

/* ----------------------------- content types ----------------------------- */

/** A stored row as callers see it: the normalized definition (the reserved SEO
 *  group injected into every page kind) plus its scope. */
function typeFromRow(r: { definition: unknown; siteId: string | null }): ContentTypeDef {
  return { ...parseStoredContentTypeDef(r.definition), siteId: r.siteId };
}

/** A site sees the shared types plus its own (#159). */
const visibleTo = (siteId: string) => or(isNull(contentType.siteId), eq(contentType.siteId, siteId));

export async function listContentTypes(db: Database, siteId: string): Promise<ContentTypeDef[]> {
  const rows = await db.select().from(contentType).where(visibleTo(siteId)).orderBy(asc(contentType.name));
  return rows.map(typeFromRow);
}

/** Per-type usage: standalone items of that type, plus pages/blocks that embed
 *  it INLINE in a content area. `inlineIn` counts distinct documents — current
 *  published + working draft only, unless `includeHistory` (the delete guard:
 *  a historical version can be restored). */
export interface ContentTypeUsage {
  items: number;
  inlineIn: number;
}
export async function contentTypeUsage(db: Database, opts: { includeHistory?: boolean } = {}): Promise<Record<string, ContentTypeUsage>> {
  const usage: Record<string, ContentTypeUsage> = {};
  const bump = (t: string, k: keyof ContentTypeUsage) => {
    (usage[t] ??= { items: 0, inlineIn: 0 })[k]++;
  };

  // Standalone instances (pages, shared blocks, globals).
  const counts = await db
    .select({ type: contentItem.type, n: sql<number>`count(*)::int` })
    .from(contentItem)
    .where(isNull(contentItem.deletedAt))
    .groupBy(contentItem.type);
  for (const c of counts) (usage[c.type] ??= { items: 0, inlineIn: 0 }).items = c.n;

  // Inline block usage: Postgres walks each version's JSONB for every nested
  // `blockType` (any depth), so only the type names cross the wire, never the
  // documents. A document counts once per block type it embeds (any locale).
  const rows = await db.execute<{ document_id: string; block_types: unknown[] }>(sql`
    SELECT document_id, jsonb_path_query_array(data, '$.**.blockType') AS block_types
    FROM content_version
    ${opts.includeHistory ? sql`` : sql`WHERE status = 'draft' OR is_current_published`}
  `);
  const byDoc = new Map<string, Set<string>>(); // documentId -> block types it embeds
  for (const r of rows) {
    const set = byDoc.get(r.document_id) ?? new Set<string>();
    for (const t of r.block_types) if (typeof t === "string") set.add(t);
    byDoc.set(r.document_id, set);
  }
  for (const types of byDoc.values()) {
    for (const t of types) bump(t, "inlineIn");
  }
  return usage;
}

// Self-teaching (rule 2): agents guess casings ("blog-post" for BlogPost —
// real 2026-06-07 run). Hand them the actual names so one retry lands.
export const typeNotFound = (name: string, available: string[]) => Errors.notFound(`Content type '${name}' (available: ${available.join(", ")})`);

/** A type by name; with `siteId`, only one that site can see (a type bound to
 *  another site reads as not found there, like a cross-site document). */
export async function getContentType(db: Queryable, name: string, siteId?: string): Promise<ContentTypeDef> {
  const scope = siteId === undefined ? undefined : visibleTo(siteId);
  const rows = await db.select().from(contentType).where(and(eq(contentType.name, name), scope)).limit(1);
  if (!rows[0]) {
    const all = await db.select({ name: contentType.name }).from(contentType).where(scope).orderBy(asc(contentType.name));
    throw typeNotFound(name, all.map((t) => t.name));
  }
  return typeFromRow(rows[0]);
}

const siteLabel = async (db: Queryable, ids: string[]): Promise<string> => {
  const rows = ids.length ? await db.select({ id: site.id, slug: site.slug }).from(site).where(inArray(site.id, ids)) : [];
  return ids.map((id) => rows.find((r) => r.id === id)?.slug ?? id).join(", ");
};

/** The scope a write asks for must name a real site, and a type bound to one
 *  site may only allow shared blocks or that site's own (#159). */
async function assertScope(db: Queryable, def: ContentTypeDef, siteId: string | null): Promise<void> {
  if (siteId === null) return;
  const found = await db.select({ id: site.id }).from(site).where(eq(site.id, siteId)).limit(1);
  if (!found[0]) {
    const all = await db.select({ id: site.id, slug: site.slug }).from(site).orderBy(asc(site.slug));
    throw Errors.validation(
      `siteId '${siteId}' is not a site. Use one of: ${all.map((s) => `"${s.id}" (${s.slug})`).join(", ")}, or null to share the type with every site.`,
      ["siteId"],
    );
  }
  const allowed = [...new Set(def.fields.flatMap((f) => (f.type === "contentArea" ? f.allowedBlocks : [])))];
  if (!allowed.length) return;
  const foreign = await db
    .select({ name: contentType.name, siteId: contentType.siteId })
    .from(contentType)
    .where(and(inArray(contentType.name, allowed), isNotNull(contentType.siteId), ne(contentType.siteId, siteId)));
  if (foreign.length) {
    throw Errors.validation(
      `'${def.name}' belongs to site ${await siteLabel(db, [siteId])}, so its content areas can't allow ${foreign.map((f) => f.name).join(", ")}, ` +
        `which belong to site ${await siteLabel(db, [...new Set(foreign.flatMap((f) => (f.siteId === null ? [] : [f.siteId])))])}. Remove them from allowedBlocks, or share those block types.`,
      ["allowedBlocks"],
    );
  }
}

/** Binding a type to `siteId` must not strand what other sites already hold:
 *  their documents or embedded blocks of the type (version history included,
 *  since a restore brings it back), or their own types allowing it as a block. */
async function assertUnusedOutside(db: Queryable, name: string, siteId: string): Promise<void> {
  const items = await db
    .selectDistinct({ siteId: contentItem.siteId })
    .from(contentItem)
    .where(and(eq(contentItem.type, name), ne(contentItem.siteId, siteId)));
  const embedded = await db.execute<{ site_id: string }>(sql`
    SELECT DISTINCT ci.site_id FROM content_version cv JOIN content_item ci ON ci.document_id = cv.document_id
    WHERE ci.site_id <> ${siteId} AND jsonb_path_exists(cv.data, '$.** ? (@.blockType == $t)', jsonb_build_object('t', ${name}::text))
  `);
  const allowing = (await db
    .select({ name: contentType.name, definition: contentType.definition })
    .from(contentType)
    .where(and(isNotNull(contentType.siteId), ne(contentType.siteId, siteId))))
    .filter((t) => parseStoredContentTypeDef(t.definition).fields.some((f) => f.type === "contentArea" && f.allowedBlocks.includes(name)))
    .map((t) => t.name);
  const sites = [...new Set([...items.map((i) => i.siteId), ...embedded.map((e) => e.site_id)])];
  if (!sites.length && !allowing.length) return;
  const parts = [
    sites.length ? `site ${await siteLabel(db, sites)} still holds content of it (trash and version history included)` : null,
    allowing.length ? `${allowing.join(", ")} (bound to another site) allow it as a block` : null,
  ].filter(Boolean);
  throw Errors.conflict(`'${name}' can't be bound to site ${await siteLabel(db, [siteId])}: ${parts.join("; ")}. Keep it shared, or move or remove that content first.`);
}

/** Admin-only: create a new content type. The body must already be schema-valid. */
export async function createContentType(
  db: Queryable,
  ctx: AccessContext,
  def: ContentTypeDef,
): Promise<ContentTypeDef> {
  requirePermission(ctx, "contenttype.manage");
  const existing = await db.select().from(contentType).where(eq(contentType.name, def.name)).limit(1);
  if (existing[0]) {
    // Names are instance-wide (content rows name their type), so say where the clash lives.
    const where = existing[0].siteId ? ` (on site ${await siteLabel(db, [existing[0].siteId])}; names are unique across every site)` : "";
    throw Errors.conflict(`Content type '${def.name}' already exists${where}`);
  }
  const siteId = def.siteId ?? null;
  await assertScope(db, def, siteId);
  // The reserved SEO group is system-managed: strip it from what we store so
  // it's defined once (in shared) and injected on read — never duplicated/stale.
  const stored = toStoredDefinition(def);
  await db.insert(contentType).values({
    name: stored.name,
    displayName: stored.displayName,
    kind: stored.kind,
    description: stored.description,
    icon: stored.icon,
    definition: stored,
    siteId,
  });
  return { ...withSeoGroup(stored), siteId };
}

/**
 * Delete a content type — only when NOTHING uses it. Guard is server-side: any
 * standalone item or inline embedding — in ANY version, history included, since
 * a restore would resurrect it — refuses the delete (409), so a type in use can
 * never be removed out from under existing content. Forward-only; a reseed
 * would recreate seed types.
 */
export async function deleteContentType(db: Database, ctx: AccessContext, name: string): Promise<void> {
  requirePermission(ctx, "contenttype.manage");
  const rows = await db.select().from(contentType).where(eq(contentType.name, name)).limit(1);
  if (!rows[0]) throw Errors.notFound(`Content type '${name}'`);
  const usage = (await contentTypeUsage(db, { includeHistory: true }))[name];
  if (usage && (usage.items > 0 || usage.inlineIn > 0)) {
    const parts = [usage.items ? `${usage.items} item(s)` : null, usage.inlineIn ? `embedded in ${usage.inlineIn} page(s), version history included` : null].filter(Boolean);
    throw Errors.conflict(`'${name}' is still in use (${parts.join(", ")}). Remove those first.`);
  }
  await db.delete(contentType).where(eq(contentType.name, name));
  announceDeliveryChange(db, rows[0].siteId, "content-type");
}

/**
 * Admin-only: update a content type. `name` and `kind` are immutable (they key
 * existing content rows). Existing content is NOT migrated — renaming/retyping a
 * field orphans its stored JSONB value and adding a required field will block the
 * next re-publish of existing items (documented; the UI warns).
 */
export async function updateContentType(
  db: Database,
  ctx: AccessContext,
  name: string,
  def: ContentTypeDef,
): Promise<{ next: ContentTypeDef; prev: ContentTypeDef }> {
  const result = await applyContentTypeUpdate(db, ctx, name, def);
  // Only that site hears a change to a type it alone has (before and after).
  const only = result.next.siteId ?? null;
  announceDeliveryChange(db, only !== null && only === result.prev.siteId ? only : null, "content-type");
  return result;
}

/** updateContentType without the announcement, for a caller inside a
 *  transaction — it announces once the transaction has committed. */
export async function applyContentTypeUpdate(
  db: Queryable,
  ctx: AccessContext,
  name: string,
  def: ContentTypeDef,
): Promise<{ next: ContentTypeDef; prev: ContentTypeDef }> {
  requirePermission(ctx, "contenttype.manage");
  if (def.name !== name) throw Errors.badRequest("Content type name is immutable");
  const rows = await db.select().from(contentType).where(eq(contentType.name, name)).limit(1);
  if (!rows[0]) throw Errors.notFound(`Content type '${name}'`);
  const prev = typeFromRow(rows[0]);
  if (def.kind !== prev.kind) throw Errors.conflict("Content type kind is immutable");
  const siteId = def.siteId === undefined ? rows[0].siteId : def.siteId;
  await assertScope(db, def, siteId);
  if (siteId !== null && siteId !== rows[0].siteId) await assertUnusedOutside(db, name, siteId);
  // Strip the reserved SEO group before storing (system-managed, injected on read).
  const stored = toStoredDefinition(def);
  await db
    .update(contentType)
    .set({ displayName: stored.displayName, description: stored.description, icon: stored.icon, definition: stored, siteId })
    .where(eq(contentType.name, name));
  return { next: { ...withSeoGroup(stored), siteId }, prev };
}

/** Which public/private exposure flags changed between two type versions (for audit). */
export function deliveryFlagDelta(prev: ContentTypeDef, next: ContentTypeDef): Record<string, string> {
  const prevMap = new Map(prev.fields.map((f) => [f.name, f.delivery]));
  const delta: Record<string, string> = {};
  for (const f of next.fields) {
    const before = prevMap.get(f.name);
    if (before && before !== f.delivery) delta[f.name] = `${before}→${f.delivery}`;
    else if (!before) delta[f.name] = `new:${f.delivery}`;
  }
  return delta;
}
