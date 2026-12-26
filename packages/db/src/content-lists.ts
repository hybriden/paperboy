import { type BlockSummary, dateSortKey, type FieldDef, pageDates, type PageSummary, sortByRule, type TreeNode } from "@paperboy/shared";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { resolveDefaultLocale } from "./content-locales.js";
import { computePath } from "./content-paths.js";
import { type VariantState, variantStatesBatch } from "./content-variants.js";
import { contentItem, contentVersion } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { currentContentTypes } from "./type-cache.js";

interface TreeSort {
  rule: string;
  dataField: string | null;
  dateRule: boolean;
}

function treeSortOf(rule: string): TreeSort {
  const bareRule = rule.startsWith("-") ? rule.slice(1) : rule;
  return { rule, dataField: bareRule.startsWith("data.") ? bareRule.slice(5) : null, dateRule: bareRule === "publishedAt" || bareRule === "modifiedAt" };
}

interface TreeRow {
  node: TreeNode;
  createdAt: number;
  dates: { publishedAt: number | null; modifiedAt: number | null } | null;
  dataValue: unknown;
}

function treeRowOf(
  item: typeof contentItem.$inferSelect,
  states: Record<string, VariantState>,
  sort: TreeSort,
  level: { defaultLocale: string | null; childCountBy: Map<string | null, number>; fieldsOf: Map<string, FieldDef[]> },
): TreeRow {
  const localesSummary: TreeNode["locales"] = {};
  for (const [code, s] of Object.entries(states)) {
    localesSummary[code] = { status: s.status, hasUnpublishedChanges: s.hasUnpublishedChanges };
  }
  const [anyState] = Object.values(states);
  const sortState = sort.dataField || sort.dateRule ? (level.defaultLocale && states[level.defaultLocale]) || anyState : undefined;
  const live = sort.dateRule ? sortState?.live : null;
  const dates = live
    ? pageDates(level.fieldsOf.get(item.type) ?? [], live.data, { createdAt: item.createdAt, firstPublishedAt: live.firstPublishedAt, publishedAt: live.publishedAt })
    : null;
  return {
    node: {
      documentId: item.documentId,
      type: item.type,
      kind: item.kind,
      parentId: item.parentId,
      sortIndex: item.sortIndex,
      childSort: item.childSort,
      name: anyState?.name ?? item.documentId,
      locales: localesSummary,
      hasChildren: (level.childCountBy.get(item.documentId) ?? 0) > 0,
    },
    createdAt: item.createdAt.getTime(),
    dates: dates && { publishedAt: dateSortKey(dates.publishedAt), modifiedAt: dateSortKey(dates.modifiedAt) },
    dataValue: sort.dataField ? sortState?.data?.[sort.dataField] : undefined,
  };
}

function treeSortKey(r: TreeRow, field: string): unknown {
  if (field === "name") return r.node.name;
  if (field === "createdAt") return r.createdAt;
  if (field === "publishedAt" || field === "modifiedAt") return r.dates?.[field] ?? null;
  return field.startsWith("data.") ? r.dataValue : null;
}

export async function getTree(
  db: Database,
  ctx: AccessContext,
  parentId: string | null,
): Promise<TreeNode[]> {
  requirePermission(ctx, "content.read");
  const [items, rule] = await Promise.all([
    db
      .select()
      .from(contentItem)
      .where(
        and(
          parentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, parentId),
          eq(contentItem.kind, "page"),
          isNull(contentItem.deletedAt),
          eq(contentItem.siteId, ctx.siteId),
        ),
      )
      .orderBy(asc(contentItem.sortIndex), asc(contentItem.id)),
    parentId
      ? db.select({ cs: contentItem.childSort }).from(contentItem).where(eq(contentItem.documentId, parentId)).limit(1).then((r) => r[0]?.cs ?? "manual")
      : Promise.resolve("manual"),
  ]);

  const visible = items.filter(
    (i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId),
  );
  const sort = treeSortOf(rule);

  const visibleIds = visible.map((i) => i.documentId);
  const [defaultLocale, statesById, childCounts, types] = await Promise.all([
    sort.dataField || sort.dateRule ? resolveDefaultLocale(db, ctx.siteId) : Promise.resolve(null),
    variantStatesBatch(db, visibleIds, sort.dataField !== null, sort.dateRule),
    visibleIds.length
      ? db
          .select({ parentId: contentItem.parentId, c: sql<number>`count(*)::int` })
          .from(contentItem)
          .where(and(inArray(contentItem.parentId, visibleIds), eq(contentItem.kind, "page"), isNull(contentItem.deletedAt)))
          .groupBy(contentItem.parentId)
      : Promise.resolve([]),
    sort.dateRule ? currentContentTypes(db) : Promise.resolve([]),
  ]);
  const childCountBy = new Map(childCounts.map((r) => [r.parentId, r.c]));
  const fieldsOf = new Map(types.map((t) => [t.name, t.def.fields]));

  const rows = visible.map((item) => treeRowOf(item, statesById.get(item.documentId) ?? {}, sort, { defaultLocale, childCountBy, fieldsOf }));
  const ordered = rule === "manual" ? rows : sortByRule(rows, rule, treeSortKey);
  return ordered.map((r) => r.node);
}

export async function listBlocks(db: Database, ctx: AccessContext): Promise<BlockSummary[]> {
  return listOfKind(db, ctx, "block");
}

export async function listGlobals(db: Database, ctx: AccessContext): Promise<BlockSummary[]> {
  return listOfKind(db, ctx, "global");
}

async function listOfKind(db: Database, ctx: AccessContext, kind: "block" | "global"): Promise<BlockSummary[]> {
  requirePermission(ctx, "content.read");
  const items = await db
    .select()
    .from(contentItem)
    .where(and(eq(contentItem.kind, kind), isNull(contentItem.deletedAt), eq(contentItem.siteId, ctx.siteId)))
    .orderBy(asc(contentItem.id));
  const visible = items.filter((i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId));
  const blockStates = await variantStatesBatch(db, visible.map((i) => i.documentId));
  const out: BlockSummary[] = [];
  for (const item of visible) {
    const states = blockStates.get(item.documentId) ?? {};
    const locales: BlockSummary["locales"] = {};
    for (const [code, s] of Object.entries(states)) {
      locales[code] = { status: s.status, hasUnpublishedChanges: s.hasUnpublishedChanges };
    }
    out.push({
      documentId: item.documentId,
      type: item.type,
      name: Object.values(states)[0]?.name ?? item.documentId,
      locales,
      folderId: item.folderId ?? null,
    });
  }
  return out;
}

export async function listPages(db: Database, ctx: AccessContext): Promise<PageSummary[]> {
  requirePermission(ctx, "content.read");
  const items = await db
    .select()
    .from(contentItem)
    .where(and(eq(contentItem.kind, "page"), isNull(contentItem.deletedAt), eq(contentItem.siteId, ctx.siteId)))
    .orderBy(asc(contentItem.sortIndex), asc(contentItem.id));
  const visible = items.filter((i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId));
  const pageStates = await variantStatesBatch(db, visible.map((i) => i.documentId));
  const out: PageSummary[] = [];
  for (const item of visible) {
    const states = pageStates.get(item.documentId) ?? {};
    const locales: PageSummary["locales"] = {};
    for (const [code, s] of Object.entries(states)) {
      locales[code] = { status: s.status, hasUnpublishedChanges: s.hasUnpublishedChanges };
    }
    out.push({
      documentId: item.documentId,
      name: Object.values(states)[0]?.name ?? item.documentId,
      parentId: item.parentId,
      type: item.type,
      locales,
    });
  }
  return out;
}

export interface SearchHit {
  documentId: string;
  type: string;
  kind: "page" | "block" | "global";
  name: string;
  locale: string;
  urlPath: string | null;
}

export async function searchContent(
  db: Database,
  ctx: AccessContext,
  query: string,
  opts: { limit?: number } = {},
): Promise<SearchHit[]> {
  requirePermission(ctx, "content.read");
  const q = query.trim();
  if (q.length < 1) return [];
  if (!ctx.readSiteWide && ctx.sections.length === 0) return [];
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const pattern = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

  const rows = await db
    .selectDistinctOn([contentVersion.documentId], {
      documentId: contentVersion.documentId,
      locale: contentVersion.locale,
      name: contentVersion.name,
      type: contentItem.type,
      kind: contentItem.kind,
    })
    .from(contentVersion)
    .innerJoin(contentItem, eq(contentItem.documentId, contentVersion.documentId))
    .where(
      and(
        isNull(contentItem.deletedAt),
        eq(contentItem.siteId, ctx.siteId),
        ctx.readSiteWide ? undefined : inArray(sql`coalesce(${contentItem.sectionId}, ${contentItem.documentId})`, ctx.sections),
        or(eq(contentVersion.status, "draft"), eq(contentVersion.isCurrentPublished, true)),
        or(ilike(contentVersion.name, pattern), ilike(contentVersion.slug, pattern)),
      ),
    )
    .orderBy(contentVersion.documentId, desc(contentVersion.isCurrentPublished), desc(contentVersion.versionNumber))
    .limit(limit);

  const hits: SearchHit[] = rows.map((r) => ({
    documentId: r.documentId,
    type: r.type,
    kind: r.kind,
    name: r.name,
    locale: r.locale,
    urlPath: null,
  }));
  await Promise.all(hits.map(async (h) => {
    if (h.kind === "page") h.urlPath = await computePath(db, h.documentId, h.locale);
  }));
  return hits;
}
