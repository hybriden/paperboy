import {
  type ContentTypeDef,
  type DeliveryContent,
  type FieldDef,
  formSpecFrom,
  isCreativeWorkType,
  isFormType,
  pageDates,
  scalarToString,
  SCHEMA_WRAPPER_TYPES,
  type SharedBlockResolver,
} from "@paperboy/shared";
import { and, asc, eq, inArray, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { areaBlockOf, documentIdOf } from "./area-block.js";
import { absoluteAssetUrl, getAssetRow } from "./assets.js";
import type { Database } from "./client.js";
import { localeChainFrom } from "./content-locales.js";
import {
  absolutizeRichTextImages,
  asImage,
  asText,
  canonicalPathOf,
  isImg,
  isRichTextDoc,
  isScalarOrScalarArray,
  isStr,
  roleOrConvention,
  type SchemaNode,
  schemaPropValue,
  schemaTypeOf,
} from "./delivery-values.js";
import { type LiveExperiment, liveExperiments } from "./live-experiments.js";
import { isRecord, must } from "./narrow.js";
import { asset, contentItem, contentVersion, locale } from "./schema.js";
import { currentContentTypes } from "./type-cache.js";

// Why: Every delivery read goes through resolveContent; a second read path would bypass the draft and private-field rules.
export type Perspective = "published" | "preview";

export const MAX_POPULATE_DEPTH = 4;
// Why: Work grows exponentially with depth in a wide reference graph, so one request has a total limit.
const MAX_RESOLVE_NODES = 500;

export type VersionRow = typeof contentVersion.$inferSelect;
export type ItemRow = Pick<typeof contentItem.$inferSelect, "type" | "kind" | "parentId">;

const versionOf = (documentIds: string[] | SQLWrapper): SQL =>
  Array.isArray(documentIds) ? inArray(contentVersion.documentId, documentIds) : inArray(contentVersion.documentId, documentIds);

export class DeliveryCtx {
  types = new Map<string, ContentTypeDef>();
  assets = new Map<string, typeof asset.$inferSelect | null>();
  versionsByDoc = new Map<string, (typeof contentVersion.$inferSelect)[]>();
  locales: (typeof locale.$inferSelect)[] | null = null;
  nodesResolved = 0;
  // Why: Covers every row in the response: an ETag from the root row alone leaves a CDN on stale embedded blocks and ancestors.
  maxCv = 0;
  withinResolveBudget(): boolean {
    return this.nodesResolved < MAX_RESOLVE_NODES;
  }
  constructor(
    public db: Database,
    public siteId: string,
    public now: Date = new Date(),
  ) {}

  async asset(documentId: string): Promise<typeof asset.$inferSelect | null> {
    const hit = this.assets.get(documentId);
    if (hit !== undefined) return hit;
    const row = await getAssetRow(this.db, documentId, this.siteId);
    this.assets.set(documentId, row);
    return row;
  }

  // Why: Never load history for published reads: on 2,000 articles that was about 42 MB of heap per request with a public key.
  selectableVersions(documentIds: string[] | SQLWrapper, perspective: Perspective) {
    return this.db
      .select()
      .from(contentVersion)
      .where(
        perspective === "published"
          ? and(versionOf(documentIds), eq(contentVersion.isCurrentPublished, true))
          :
            and(
              versionOf(documentIds),
              or(
                eq(contentVersion.status, "draft"),
                eq(contentVersion.isCurrentPublished, true),
                sql`${contentVersion.versionNumber} = (select max(v2.version_number) from content_version v2 where v2.document_id = ${contentVersion.documentId} and v2.locale = ${contentVersion.locale})`,
              ),
            ),
      );
  }

  async docVersions(documentId: string, perspective: Perspective): Promise<(typeof contentVersion.$inferSelect)[]> {
    const key = `${perspective}:${documentId}`;
    const hit = this.versionsByDoc.get(key);
    if (hit) return hit;
    const rows = await this.selectableVersions([documentId], perspective);
    this.versionsByDoc.set(key, rows);
    return rows;
  }

  cacheVersions(documentIds: string[], rows: (typeof contentVersion.$inferSelect)[], perspective: Perspective): void {
    const grouped = new Map<string, (typeof contentVersion.$inferSelect)[]>(documentIds.map((id) => [id, []]));
    for (const r of rows) grouped.get(r.documentId)?.push(r);
    for (const [id, rs] of grouped) if (!this.versionsByDoc.has(`${perspective}:${id}`)) this.versionsByDoc.set(`${perspective}:${id}`, rs);
  }

  async primeVersions(documentIds: string[], perspective: Perspective): Promise<void> {
    const missing = documentIds.filter((id) => !this.versionsByDoc.has(`${perspective}:${id}`));
    if (!missing.length) return;
    const rows = await this.selectableVersions(missing, perspective);
    const grouped = new Map<string, (typeof contentVersion.$inferSelect)[]>();
    for (const id of missing) grouped.set(id, []);
    for (const r of rows) grouped.get(r.documentId)?.push(r);
    for (const [id, rs] of grouped) this.versionsByDoc.set(`${perspective}:${id}`, rs);
  }

  private _siteSettings: Promise<Array<{ documentId: string }>> | undefined;
  private siteSettingsRows(): Promise<Array<{ documentId: string }>> {
    this._siteSettings ??= this.db
      .select({ documentId: contentItem.documentId })
      .from(contentItem)
      .where(and(eq(contentItem.type, "SiteSettings"), eq(contentItem.kind, "global"), isNull(contentItem.deletedAt), eq(contentItem.siteId, this.siteId)))
      .orderBy(asc(contentItem.id))
      .limit(1)
      // Why: A drizzle query is a lazy thenable that runs again on every await; then() turns it into a real promise.
      .then((rows) => rows);
    return this._siteSettings;
  }

  private _siteName: string | null | undefined;
  private siteSettingsPrimed: Promise<void> | undefined;
  async siteName(perspective: Perspective, loc: string): Promise<string | null> {
    if (this._siteName !== undefined) return this._siteName;
    const rows = await this.siteSettingsRows();
    await this.siteSettingsPrimed?.catch(() => undefined);
    let name: string | null = null;
    if (rows[0]) {
      const found = await variantRow(this, perspective, rows[0].documentId, loc);
      // Why: The sanitized value, not the raw row: a siteName marked private otherwise shows up as og:site_name on every page.
      if (found) {
        const publicData = await sanitize(
          this,
          perspective,
          "SiteSettings",
          found.row.data,
          found.usedLocale,
          0,
        );
        const sn = publicData.siteName;
        name = typeof sn === "string" && sn.trim() ? sn : null;
      }
    }
    this._siteName = name;
    return name;
  }

  private _siteIdentity: Record<string, unknown> | null | undefined;
  async siteIdentity(perspective: Perspective, loc: string): Promise<Record<string, unknown> | null> {
    if (this._siteIdentity !== undefined) return this._siteIdentity;
    this._siteIdentity = null;
    const rows = await this.siteSettingsRows();
    await this.siteSettingsPrimed?.catch(() => undefined);
    if (rows[0]) this._siteIdentity = (await resolveContent(this, perspective, rows[0].documentId, loc, 0))?.jsonLd ?? null;
    return this._siteIdentity;
  }

  private _experiments = new Map<Perspective, Promise<LiveExperiment[]>>();
  async experimentsOn(perspective: Perspective, documentId: string, loc: string): Promise<LiveExperiment[]> {
    const loading = this._experiments.get(perspective) ?? liveExperiments(this.db, this.siteId, perspective === "preview");
    this._experiments.set(perspective, loading);
    return (await loading).filter((e) => e.documentId === documentId && e.locale === loc);
  }

  private typesLoaded: Promise<void> | null = null;
  private loadTypes(): Promise<void> {
    this.typesLoaded ??= currentContentTypes(this.db).then((types) => {
      for (const t of types) this.types.set(t.name, t.def);
    });
    return this.typesLoaded;
  }
  async type(name: string): Promise<ContentTypeDef | null> {
    const hit = this.types.get(name);
    if (hit) return hit;
    await this.loadTypes();
    return this.types.get(name) ?? null;
  }

  private localesLoaded: Promise<(typeof locale.$inferSelect)[]> | null = null;
  private loadLocales(): Promise<(typeof locale.$inferSelect)[]> {
    this.localesLoaded ??= this.db
      .select()
      .from(locale)
      .then((rows) => (this.locales = rows));
    return this.localesLoaded;
  }

  warm(perspective: Perspective, opts: { page?: boolean } = {}): this {
    const started: Promise<unknown>[] = [this.loadTypes(), this.loadLocales()];
    if (opts.page !== false) {
      this.siteSettingsPrimed = this.siteSettingsRows().then(async (rows) => {
        if (rows[0]) await Promise.all([this.primeItems([rows[0].documentId]), this.primeVersions([rows[0].documentId], perspective)]);
      });
      started.push(this.siteSettingsPrimed, this.experimentsOn(perspective, "", ""));
    }
    for (const p of started) p.catch(() => undefined);
    return this;
  }

  // Why: The filter must match item(), or priming the cache changes what is delivered.
  async primeItems(documentIds: string[]): Promise<void> {
    const missing = [...new Set(documentIds)].filter((id) => !this.items.has(id));
    if (!missing.length) return;
    const rows = await this.db
      .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
      .from(contentItem)
      .where(and(inArray(contentItem.documentId, missing), isNull(contentItem.deletedAt), eq(contentItem.siteId, this.siteId)));
    for (const id of missing) this.items.set(id, null);
    for (const r of rows) this.items.set(r.documentId, { type: r.type, kind: r.kind, parentId: r.parentId });
  }

  async primeAncestors(documentIds: string[], perspective: Perspective): Promise<void> {
    const needed = documentIds.filter((id) => {
      for (let cur: string | null = id, n = 0; cur && n < 64; n++) {
        if (!this.items.has(cur)) return true;
        cur = this.items.get(cur)?.parentId ?? null;
      }
      return false;
    });
    if (!needed.length) return;
    const ids = sql.join([...new Set(needed)].map((id) => sql`${id}`), sql`, `);
    const rows = await this.db.execute<{ document_id: string; type: string; kind: ItemRow["kind"]; parent_id: string | null }>(sql`
      WITH RECURSIVE chain AS (
        SELECT document_id, type, kind, parent_id FROM content_item
          WHERE document_id IN (${ids}) AND deleted_at IS NULL AND site_id = ${this.siteId}
        UNION
        SELECT c.document_id, c.type, c.kind, c.parent_id FROM content_item c
          JOIN chain ON c.document_id = chain.parent_id
          WHERE c.deleted_at IS NULL AND c.site_id = ${this.siteId}
      ) SELECT document_id, type, kind, parent_id FROM chain`);
    for (const r of rows) this.items.set(r.document_id, { type: r.type, kind: r.kind, parentId: r.parent_id });
    await this.primeVersions(rows.map((r) => r.document_id), perspective);
  }

  async primeAssets(documentIds: string[]): Promise<void> {
    const missing = [...new Set(documentIds)].filter((id) => !this.assets.has(id));
    if (!missing.length) return;
    const rows = await this.db.select().from(asset).where(and(inArray(asset.documentId, missing), eq(asset.siteId, this.siteId)));
    for (const id of missing) this.assets.set(id, null);
    for (const r of rows) this.assets.set(r.documentId, r);
  }

  items = new Map<string, ItemRow | null>();
  async item(documentId: string): Promise<ItemRow | null> {
    const hit = this.items.get(documentId);
    if (hit !== undefined) return hit;
    const rows = await this.db
      .select({ type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
      .from(contentItem)
      .where(and(eq(contentItem.documentId, documentId), isNull(contentItem.deletedAt), eq(contentItem.siteId, this.siteId)))
      .limit(1);
    const row = rows[0] ?? null;
    this.items.set(documentId, row);
    return row;
  }

  async localeChain(code: string, perspective: Perspective): Promise<string[]> {
    const locales = this.locales ?? (await this.loadLocales());
    const chain = localeChainFrom(locales, code);
    if (perspective === "preview") return chain;
    const disabled = new Set(locales.filter((l) => !l.enabled).map((l) => l.code));
    return chain.filter((c) => !disabled.has(c));
  }

  async enabledLocaleCodes(): Promise<string[]> {
    const locales = this.locales ?? (await this.loadLocales());
    return [...locales]
      .filter((l) => l.enabled)
      .sort((a, b) => a.sortIndex - b.sortIndex)
      .map((l) => l.code);
  }
}

function selectRow(
  rows: (typeof contentVersion.$inferSelect)[],
  perspective: Perspective,
): (typeof contentVersion.$inferSelect) | null {
  if (perspective === "published") {
    return rows.find((r) => r.isCurrentPublished) ?? null;
  }
  const draft = rows.find((r) => r.status === "draft");
  if (draft) return draft;
  const published = rows.find((r) => r.isCurrentPublished);
  if (published) return published;
  if (rows.length === 0) return null;
  return rows.reduce((a, b) => (b.versionNumber > a.versionNumber ? b : a));
}

export function publishWindowOpen(r: typeof contentVersion.$inferSelect, now: Date): boolean {
  if (r.publishAt && r.publishAt > now) return false;
  if (r.expireAt && r.expireAt <= now) return false;
  return true;
}

function rowForLocale(
  all: (typeof contentVersion.$inferSelect)[],
  perspective: Perspective,
  code: string,
  now: Date,
): (typeof contentVersion.$inferSelect) | null {
  let candidates = all.filter((r) => r.locale === code);
  if (perspective === "published") candidates = candidates.filter((r) => publishWindowOpen(r, now));
  return selectRow(candidates, perspective);
}

export async function variantRow(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  loc: string,
): Promise<{ row: typeof contentVersion.$inferSelect; usedLocale: string } | null> {
  const all = await ctx.docVersions(documentId, perspective);
  for (const code of await ctx.localeChain(loc, perspective)) {
    const row = rowForLocale(all, perspective, code, ctx.now);
    if (row) {
      if (row.cv > ctx.maxCv) ctx.maxCv = row.cv;
      return { row, usedLocale: code };
    }
  }
  return null;
}

// Why: Shared fields are stored per locale, so gaps are filled from the others, under the same perspective so no draft leaks.
export async function fillNonLocalizedFields(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  typeName: string,
  data: Record<string, unknown>,
  usedLocale: string,
  loc: string,
): Promise<Record<string, unknown>> {
  const def = await ctx.type(typeName);
  if (!def) return data;
  const missing = def.fields.filter((f) => !f.localized && data[f.name] === undefined);
  if (!missing.length) return data;
  const chain = await ctx.localeChain(loc, perspective);
  const others = (await ctx.enabledLocaleCodes()).filter((c) => !chain.includes(c));
  const rest = [...chain.slice(chain.indexOf(usedLocale) + 1), ...others];
  if (!rest.length) return data;
  const all = await ctx.docVersions(documentId, perspective);
  const out = { ...data };
  let open = missing.map((f) => f.name);
  for (const code of rest) {
    if (!open.length) break;
    const row = rowForLocale(all, perspective, code, ctx.now);
    if (!row) continue;
    const rowData = row.data;
    open = open.filter((name) => {
      if (rowData[name] === undefined) return true;
      out[name] = rowData[name];
      return false;
    });
  }
  return out;
}

function publicFieldTypes(def: ContentTypeDef): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of def.fields) if (f.delivery === "public") out[f.name] = f.type;
  return out;
}

function unsetFieldValue(f: FieldDef, perspective: Perspective): unknown {
  // Why: A content area is always present, if only as [], so a frontend can tell an empty one from a type that has none.
  if (f.type === "contentArea") return [];
  if (perspective === "preview" && f.type === "richtext") return null;
  if (perspective === "preview" && (f.type === "text" || f.type === "markdown")) return "";
  return undefined;
}

async function sanitize(
  ctx: DeliveryCtx,
  perspective: Perspective,
  typeName: string,
  data: Record<string, unknown>,
  loc: string,
  depth: number,
): Promise<Record<string, unknown>> {
  const def = await ctx.type(typeName);
  if (!def) return {};
  const out: Record<string, unknown> = {};
  for (const f of def.fields) {
    if (f.delivery !== "public") continue;
    const v = data[f.name];
    const delivered = v === undefined ? unsetFieldValue(f, perspective) : await sanitizeValue(ctx, perspective, f, v, loc, depth);
    if (delivered !== undefined) out[f.name] = delivered;
  }
  return out;
}

async function sanitizeValue(ctx: DeliveryCtx, perspective: Perspective, f: FieldDef, v: unknown, loc: string, depth: number): Promise<unknown> {
  if (f.type === "image") {
    const id = typeof v === "string" ? v : "";
    const a = id ? await ctx.asset(id) : null;
    return a ? { documentId: a.documentId, url: absoluteAssetUrl(a.url), alt: a.alt, mime: a.mime } : null;
  }
  if (f.type === "reference" && v && typeof v === "object") return sanitizeReference(ctx, perspective, v, loc, depth);
  if (f.type === "link" && v !== null) return resolveLink(ctx, perspective, v, loc);
  if (f.type === "richtext" && isRichTextDoc(v)) return absolutizeRichTextImages(v);
  if (f.type === "contentArea" && Array.isArray(v)) return sanitizeArea(ctx, perspective, v, loc, depth);
  if (isScalarOrScalarArray(v)) return v;
  // Why: A value that does not fit the field's current type may be blocks left by a retype, private fields included.
  return null;
}

async function sanitizeReference(ctx: DeliveryCtx, perspective: Perspective, v: object, loc: string, depth: number): Promise<unknown> {
  const documentId = documentIdOf(v);
  if (!documentId) return null;
  if (depth > 0 && ctx.withinResolveBudget()) return resolveContent(ctx, perspective, documentId, loc, depth - 1);
  return (await isVisible(ctx, perspective, documentId, loc)) ? { documentId, type: (isRecord(v) ? v.type : null) ?? null } : null;
}

async function sanitizeArea(ctx: DeliveryCtx, perspective: Perspective, area: unknown[], loc: string, depth: number): Promise<unknown[]> {
  const blocks: unknown[] = [];
  for (const b of area.filter(isRecord)) {
    const blockType = scalarToString(b.blockType);
    const display = b.display ?? "automatic";
    if (b.ref) {
      const content = await sharedBlockContent(ctx, perspective, scalarToString(b.ref), blockType, loc, depth);
      if (content) blocks.push({ blockType, display, shared: true, content });
    } else if (isRecord(b.inline)) {
      const inlineData = await sanitize(ctx, perspective, blockType, b.inline, loc, depth);
      const blockDef = await ctx.type(blockType);
      blocks.push({ blockType, display, shared: false, data: inlineData, fieldTypes: blockDef ? publicFieldTypes(blockDef) : {} });
    }
  }
  return blocks;
}

async function sharedBlockContent(ctx: DeliveryCtx, perspective: Perspective, ref: string, blockType: string, loc: string, depth: number): Promise<unknown> {
  // Why: The shallow entry is checked too, or an unpublished block's id and type leak.
  if (depth > 0 && ctx.withinResolveBudget()) return resolveContent(ctx, perspective, ref, loc, depth - 1);
  return (await isVisible(ctx, perspective, ref, loc)) ? { documentId: ref, type: blockType } : null;
}

async function isVisible(ctx: DeliveryCtx, perspective: Perspective, documentId: string, loc: string): Promise<boolean> {
  return (await ctx.item(documentId)) !== null && (await variantRow(ctx, perspective, documentId, loc)) !== null;
}

// Why: One hidden ancestor makes the whole path null, or a draft's slug would show through its published child.
export async function urlPathOf(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  loc: string,
): Promise<string | null> {
  await ctx.primeAncestors([documentId], perspective);
  const item = await ctx.item(documentId);
  if (!item || item.kind !== "page") return null;
  const segments: string[] = [];
  let cur: string | null = documentId;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const row = await ctx.item(cur);
    if (!row) return null;
    const variant = await variantRow(ctx, perspective, cur, loc);
    if (!variant?.row.slug) return null;
    segments.unshift(variant.row.slug);
    cur = row.parentId;
  }
  return `/${segments.join("/")}`;
}

async function resolveLink(
  ctx: DeliveryCtx,
  perspective: Perspective,
  raw: unknown,
  loc: string,
): Promise<Record<string, unknown> | null> {
  if (typeof raw === "string") return raw.trim() ? { href: raw.trim() } : null;
  if (!raw || typeof raw !== "object") return null;
  const v = isRecord(raw) ? raw : {};
  const anchor = typeof v.anchor === "string" && v.anchor ? `#${v.anchor.replace(/^#/, "")}` : "";
  const documentId = documentIdOf(v);

  let href = typeof v.href === "string" ? v.href : "";
  if (documentId) {
    const path = await urlPathOf(ctx, perspective, documentId, loc);
    href = path ? `${path}${anchor}` : "";
  } else if (anchor && !href) {
    href = anchor;
  }

  const out: Record<string, unknown> = { href };
  if (documentId) out.documentId = documentId;
  for (const k of ["text", "target", "title"] as const) {
    if (typeof v[k] === "string" && v[k]) out[k] = v[k];
  }
  return out;
}

async function breadcrumbOf(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  loc: string,
): Promise<Array<{ name: string; urlPath: string | null }>> {
  await ctx.primeAncestors([documentId], perspective);
  const chain: Array<{ name: string; slug: string | null }> = [];
  let cur: string | null = documentId;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const row = await ctx.item(cur);
    if (!row || row.kind !== "page") break;
    const variant = await variantRow(ctx, perspective, cur, loc);
    chain.unshift({ name: variant?.row.name ?? "", slug: variant?.row.slug ?? null });
    cur = row.parentId;
  }
  const out: Array<{ name: string; urlPath: string | null }> = [];
  const segs: string[] = [];
  let broken = false;
  for (const c of chain) {
    if (c.slug === null) broken = true;
    else if (!broken) segs.push(c.slug);
    out.push({ name: c.name, urlPath: broken ? null : `/${segs.join("/")}` });
  }
  return out;
}
const MAX_SCHEMA_DEPTH = 4;

async function applySchemaProps(
  ctx: DeliveryCtx,
  perspective: Perspective,
  def: ContentTypeDef,
  data: Record<string, unknown>,
  node: SchemaNode,
  loc: string,
  depth: number,
): Promise<void> {
  for (const f of def.fields) {
    if (!f.schemaProp) continue;
    const [first, leaf] = f.schemaProp.split(".");
    const head = must(first, "a schemaProp's first segment");
    const value =
      f.type === "contentArea" ? await areaNodes(ctx, perspective, data[f.name], loc, depth) : schemaPropValue(data[f.name], leaf ?? head);
    if (value === undefined) continue;
    const wrapperType = SCHEMA_WRAPPER_TYPES[head];
    if (leaf) {
      const existing = node[head];
      const obj: SchemaNode = isRecord(existing) ? existing : {};
      if (wrapperType && !obj["@type"]) obj["@type"] = wrapperType;
      obj[leaf] = value;
      node[head] = obj;
    } else {
      node[head] = wrapperType && typeof value === "string" ? { "@type": wrapperType, name: value } : value;
    }
  }
}

async function areaNodes(ctx: DeliveryCtx, perspective: Perspective, area: unknown, loc: string, depth: number): Promise<SchemaNode[] | undefined> {
  if (!Array.isArray(area) || depth >= MAX_SCHEMA_DEPTH) return undefined;
  const nodes: SchemaNode[] = [];
  for (const entry of area) {
    const block = await areaBlock(ctx, perspective, entry, loc);
    const def = block ? await ctx.type(block.type) : null;
    if (!block || !def) continue;
    if (def.schemaType) {
      nodes.push(await schemaNode(ctx, perspective, def, block.data, loc, depth + 1));
      continue;
    }
    for (const f of def.fields) {
      if (f.type === "contentArea" && !f.schemaProp) nodes.push(...((await areaNodes(ctx, perspective, block.data[f.name], loc, depth + 1)) ?? []));
    }
  }
  return nodes.length ? nodes : undefined;
}

async function areaBlock(ctx: DeliveryCtx, perspective: Perspective, entry: unknown, loc: string): Promise<{ type: string; data: Record<string, unknown> } | null> {
  if (!isRecord(entry)) return null;
  if (isRecord(entry.data)) return { type: scalarToString(entry.blockType), data: entry.data };
  const c = entry.content;
  if (!isRecord(c)) return null;
  if (isRecord(c.data)) return c.kind === "block" ? { type: scalarToString(c.type), data: c.data } : null;
  if (typeof c.documentId !== "string" || !ctx.withinResolveBudget()) return null;
  // Why: Pages are skipped unresolved: pages teasing each other recursed until the resolve budget was spent.
  const stubType = typeof c.type === "string" ? await ctx.type(c.type) : null;
  if (stubType && stubType.kind !== "block") return null;
  const resolved = await resolveContent(ctx, perspective, c.documentId, loc, 0);
  return resolved && resolved.kind === "block" ? { type: resolved.type, data: resolved.data } : null;
}

async function schemaNode(
  ctx: DeliveryCtx,
  perspective: Perspective,
  def: ContentTypeDef,
  data: Record<string, unknown>,
  loc: string,
  depth: number,
): Promise<SchemaNode> {
  const node: SchemaNode = { "@type": def.schemaType };
  const name = asText(roleOrConvention(def, "title", data, isStr));
  const description = asText(roleOrConvention(def, "description", data, isStr));
  const image = asImage(roleOrConvention(def, "image", data, isImg));
  if (name) node.name = name;
  if (description) node.description = description;
  if (image) node.image = image.url;
  await applySchemaProps(ctx, perspective, def, data, node, loc, depth);
  return node;
}

async function authorNode(ctx: DeliveryCtx, perspective: Perspective, loc: string, author: string, siteName: string | null): Promise<SchemaNode> {
  const identity = await ctx.siteIdentity(perspective, loc);
  const names = [identity?.name, identity?.legalName, identity?.alternateName, siteName].filter((n): n is string => typeof n === "string");
  const wanted = author.trim().toLowerCase();
  if (!names.some((n) => n.trim().toLowerCase() === wanted)) return { "@type": "Person", name: author };
  return { "@type": typeof identity?.["@type"] === "string" ? identity["@type"] : "Organization", name: typeof identity?.name === "string" ? identity.name : author };
}

async function pageParts(ctx: DeliveryCtx, perspective: Perspective, def: ContentTypeDef, data: Record<string, unknown>, loc: string): Promise<SchemaNode[]> {
  const parts: SchemaNode[] = [];
  for (const f of def.fields) {
    if (f.type === "contentArea" && !f.schemaProp) parts.push(...((await areaNodes(ctx, perspective, data[f.name], loc, 0)) ?? []));
  }
  return parts;
}

function robotsOf(perspective: Perspective, noIndex: unknown): string {
  if (perspective === "preview") return "noindex, nofollow";
  return noIndex ? "noindex, follow" : "index, follow";
}

interface SeoFacts {
  title: string;
  description: string | null;
  image: { url: string; alt: string } | null;
  siteName: string | null;
}

async function pageJsonLd(
  ctx: DeliveryCtx,
  perspective: Perspective,
  def: ContentTypeDef,
  schemaType: string,
  facts: SeoFacts,
  data: Record<string, unknown>,
  loc: string,
  version: PageVersionDates,
): Promise<SchemaNode> {
  const { title, description, image, siteName } = facts;
  const jsonLd: SchemaNode = {
    "@context": "https://schema.org",
    "@type": schemaType,
  };
  if (isCreativeWorkType(schemaType)) {
    const dates = pageDates(def.fields, data, version);
    const datePublished = dates.publishedAt;
    const dateModified = dates.modifiedAt ?? version.createdAt.toISOString();
    const author = asText(roleOrConvention(def, "author", data, isStr));
    const keywords = asText(roleOrConvention(def, "keywords", data, isStr));
    jsonLd.headline = title;
    jsonLd.inLanguage = loc;
    if (description) jsonLd.description = description;
    if (image) jsonLd.image = image.url;
    if (datePublished) jsonLd.datePublished = datePublished;
    if (dateModified) jsonLd.dateModified = dateModified;
    if (author) jsonLd.author = await authorNode(ctx, perspective, loc, author, siteName);
    if (keywords) jsonLd.keywords = keywords;
  } else {
    jsonLd.name = title;
    if (description) jsonLd.description = description;
    if (image) jsonLd.image = image.url;
  }
  // Why: Applied last so an explicit mapping wins, and only from sanitized data so a private field cannot leak.
  await applySchemaProps(ctx, perspective, def, data, jsonLd, loc, 0);
  return jsonLd;
}

type PageVersionDates = Pick<VersionRow, "createdAt" | "firstPublishedAt" | "publishedAt">;

async function computeSeo(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  def: ContentTypeDef,
  name: string,
  urlPath: string | null,
  data: Record<string, unknown>,
  loc: string,
  version: PageVersionDates,
): Promise<DeliveryContent["seo"]> {
  const title = asText(data.metaTitle) ?? asText(roleOrConvention(def, "title", data, isStr)) ?? name;
  const description = asText(data.metaDescription) ?? asText(roleOrConvention(def, "description", data, isStr));
  const image = asImage(data.ogImage) ?? asImage(roleOrConvention(def, "image", data, isImg));
  const schemaType = schemaTypeOf(def);
  const siteName = await ctx.siteName(perspective, loc);
  const jsonLd = await pageJsonLd(ctx, perspective, def, schemaType, { title, description, image, siteName }, data, loc, version);
  const parts = await pageParts(ctx, perspective, def, data, loc);

  return {
    title,
    description,
    canonicalPath: canonicalPathOf(data, urlPath),
    robots: robotsOf(perspective, data.noIndex),
    og: {
      title: asText(data.ogTitle) ?? title,
      description: asText(data.ogDescription) ?? description,
      type: asText(data.ogType) ?? (schemaType === "Article" || schemaType === "BlogPosting" ? "article" : "website"),
      image,
      siteName,
    },
    twitter: { card: asText(data.twitterCard) ?? (image ? "summary_large_image" : "summary") },
    jsonLd,
    ...(parts.length ? { jsonLdParts: parts } : {}),
    breadcrumb: await breadcrumbOf(ctx, perspective, documentId, loc),
  };
}

async function sharedFormFields(ctx: DeliveryCtx, perspective: Perspective, data: Record<string, unknown>, loc: string): Promise<SharedBlockResolver> {
  const blocks = new Map<string, { blockType: string; data: Record<string, unknown> }>();
  for (const raw of Array.isArray(data.fields) ? data.fields : []) {
    const ref: unknown = isRecord(raw) ? raw.ref : undefined;
    if (typeof ref !== "string" || !ref || blocks.has(ref)) continue;
    const resolved = await resolveContent(ctx, perspective, ref, loc, 0);
    if (resolved) blocks.set(ref, { blockType: resolved.type, data: resolved.data });
  }
  return (documentId) => blocks.get(documentId);
}

export async function resolveContent(
  ctx: DeliveryCtx,
  perspective: Perspective,
  documentId: string,
  loc: string,
  depth: number,
): Promise<DeliveryContent | null> {
  await ctx.primeAncestors([documentId], perspective);
  // Why: Item first: rows of a trashed or cross-site document must not raise the response's cache version.
  const item = await ctx.item(documentId);
  if (!item) return null;
  const found = await variantRow(ctx, perspective, documentId, loc);
  if (!found) return null;
  ctx.nodesResolved++;
  const data = await fillNonLocalizedFields(
    ctx,
    perspective,
    documentId,
    item.type,
    found.row.data,
    found.usedLocale,
    loc,
  );
  await primeReferences(ctx, perspective, [[item.type, data]], depth);
  const sanitized = await sanitize(ctx, perspective, item.type, data, found.usedLocale, depth);
  const urlPath = await urlPathOf(ctx, perspective, documentId, loc);
  const def = await ctx.type(item.type);
  let seo: DeliveryContent["seo"] = null;
  if (item.kind === "page" && def) {
    seo = await computeSeo(ctx, perspective, documentId, def, found.row.name, urlPath, sanitized, found.usedLocale, found.row);
  }
  const jsonLd =
    item.kind === "global" && def?.schemaType
      ? { "@context": "https://schema.org", ...(await schemaNode(ctx, perspective, def, sanitized, found.usedLocale, 0)) }
      : undefined;
  const form = isFormType(item.type)
    ? formSpecFrom(sanitized, { sharedBlock: await sharedFormFields(ctx, perspective, data, found.usedLocale) })
    : undefined;
  const experiments = item.kind === "page" ? await deliveredExperiments(ctx, perspective, item.type, documentId, found.usedLocale, depth) : [];
  return {
    documentId,
    type: item.type,
    kind: item.kind,
    locale: found.usedLocale,
    name: found.row.name,
    slug: found.row.slug,
    urlPath,
    cv: Math.max(found.row.cv, ctx.maxCv),
    data: sanitized,
    fieldTypes: def ? publicFieldTypes(def) : {},
    seo,
    ...(jsonLd ? { jsonLd } : {}),
    ...(form ? { form } : {}),
    ...(experiments.length ? { experiments } : {}),
  };
}

// Why: Versions pass the same sanitizer as the area, and the experiment's cv must join the page's or the ETag stays the same.
async function deliveredExperiments(
  ctx: DeliveryCtx,
  perspective: Perspective,
  typeName: string,
  documentId: string,
  loc: string,
  depth: number,
): Promise<NonNullable<DeliveryContent["experiments"]>> {
  const out: NonNullable<DeliveryContent["experiments"]> = [];
  for (const e of await ctx.experimentsOn(perspective, documentId, loc)) {
    const arms: NonNullable<DeliveryContent["experiments"]>[number]["arms"] = [];
    let isPublicArea = true;
    for (const a of e.arms) {
      if (a.key === "a" || !a.blocks) {
        arms.push({ key: a.key, weight: a.weight });
        continue;
      }
      const delivered = (await sanitize(ctx, perspective, typeName, { [e.area]: a.blocks }, loc, depth))[e.area];
      if (!Array.isArray(delivered)) {
        isPublicArea = false;
        break;
      }
      arms.push({ key: a.key, weight: a.weight, blocks: delivered });
    }
    if (!isPublicArea) continue;
    ctx.maxCv = Math.max(ctx.maxCv, e.cv);
    out.push({ id: e.id, area: e.area, goal: e.goal, arms, ...(perspective === "preview" ? { status: e.status } : {}) });
  }
  return out;
}

interface PrimeTargets {
  docs: string[];
  assets: string[];
}

async function collectPrimeTargets(ctx: DeliveryCtx, name: string, values: Record<string, unknown>, level: number, into: PrimeTargets): Promise<void> {
  const def = await ctx.type(name);
  if (!def || level > MAX_POPULATE_DEPTH + 2) return;
  for (const f of def.fields) {
    if (f.delivery !== "public") continue;
    const v = values[f.name];
    if ((f.type === "image" || f.type === "media") && typeof v === "string" && v) into.assets.push(v);
    if (f.type === "reference" || f.type === "link") {
      const id = documentIdOf(v);
      if (id) into.docs.push(id);
    }
    if (f.type !== "contentArea" || !Array.isArray(v)) continue;
    for (const b of v.map(areaBlockOf)) {
      if (b.ref) into.docs.push(b.ref);
      else if (b.inline) await collectPrimeTargets(ctx, b.blockType, b.inline, level + 1, into);
    }
  }
}

export async function selectableData(ctx: DeliveryCtx, documentId: string, perspective: Perspective): Promise<Record<string, unknown>[]> {
  const rows = (await ctx.docVersions(documentId, perspective)).filter((row) => row.status === "draft" || row.isCurrentPublished);
  return rows.map((row) => row.data).filter(isRecord);
}

export async function primeReferences(ctx: DeliveryCtx, perspective: Perspective, roots: Array<[typeName: string, data: Record<string, unknown>]>, depth: number): Promise<void> {
  let targets: PrimeTargets = { docs: [], assets: [] };
  for (const [typeName, data] of roots) await collectPrimeTargets(ctx, typeName, data, 0, targets);
  for (let level = 0; level <= depth && (targets.docs.length || targets.assets.length); level++) {
    const { docs, assets } = targets;
    const batch = [...new Set(docs)].filter((id) => !ctx.items.has(id));
    await Promise.all([ctx.primeItems(docs), ctx.primeVersions(docs, perspective), ctx.primeAssets(assets)]);
    targets = { docs: [], assets: [] };
    if (level === depth) break;
    for (const id of batch) {
      const it = ctx.items.get(id);
      if (!it) continue;
      for (const data of await selectableData(ctx, id, perspective)) await collectPrimeTargets(ctx, it.type, data, 0, targets);
    }
  }
}
