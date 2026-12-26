import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { must } from "./narrow.js";
import { contentTypeUsage } from "./content.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { asset, contentItem, contentType, contentVersion, locale, webhook } from "./schema.js";

export interface DashboardWipEntry {
  documentId: string;
  name: string;
  type: string;
  kind: string;
  locale: string;
  change: "new" | "updated";
  at: string;
}

export interface DashboardScheduledEntry {
  documentId: string;
  name: string;
  locale: string;
  action: "publish" | "unpublish";
  at: string;
}

export interface DashboardData {
  wip: DashboardWipEntry[];
  wipTotal: number;
  scheduled: DashboardScheduledEntry[];
  translation: {
    locale: string;
    displayName: string;
    missing: number;
    pages: { documentId: string; name: string }[];
  }[];
  housekeeping: {
    trash: number;
    unusedBlocks: number;
    emptyTypes: number;
    missingAlt: number;
    failingWebhooks: number | null;
  };
  imagesMissingAlt: { documentId: string; url: string; filename: string }[];
  unusedBlocksList: { documentId: string; name: string; type: string }[];
  emptyTypesList: { name: string; displayName: string; kind: string }[];
}

const LIST_LIMIT = 10;

export async function getDashboard(db: Database, ctx: AccessContext): Promise<DashboardData> {
  requirePermission(ctx, "content.read");

  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, sectionId: contentItem.sectionId })
    .from(contentItem)
    .where(and(isNull(contentItem.deletedAt), eq(contentItem.siteId, ctx.siteId)));
  const visible = items.filter((i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId));
  const byId = new Map(visible.map((i) => [i.documentId, i]));
  const visibleIds = [...byId.keys()];

  const [{ wip, wipTotal }, { scheduled }, { translation }, { trash }, { unusedBlocks, unusedBlocksList }, { emptyTypes, emptyTypesList }, { missingAlt, imagesMissingAlt }, { failingWebhooks }] = await Promise.all([
    (async () => {
    let wip: DashboardWipEntry[] = [];
    let wipTotal = 0;
    if (visibleIds.length > 0) {
      const drafts = await db
        .select({ documentId: contentVersion.documentId, locale: contentVersion.locale, name: contentVersion.name, createdAt: contentVersion.createdAt })
        .from(contentVersion)
        .where(and(eq(contentVersion.status, "draft"), inArray(contentVersion.documentId, visibleIds)))
        .orderBy(desc(contentVersion.createdAt));
      const published = await db
        .select({ documentId: contentVersion.documentId, locale: contentVersion.locale })
        .from(contentVersion)
        .where(and(eq(contentVersion.isCurrentPublished, true), inArray(contentVersion.documentId, visibleIds)));
      const pubSet = new Set(published.map((p) => `${p.documentId}\u0000${p.locale}`));
      wipTotal = drafts.length;
      wip = drafts.slice(0, LIST_LIMIT).map((d) => {
        const item = must(byId.get(d.documentId), `the content item '${d.documentId}'`);
        return {
          documentId: d.documentId,
          name: d.name,
          type: item.type,
          kind: item.kind,
          locale: d.locale,
          change: pubSet.has(`${d.documentId}\u0000${d.locale}`) ? ("updated" as const) : ("new" as const),
          at: d.createdAt.toISOString(),
        };
      });
    }
      return { wip, wipTotal };
    })(),
    (async () => {
    let scheduled: DashboardScheduledEntry[] = [];
    if (visibleIds.length > 0) {
      const goLives = await db
        .select({ documentId: contentVersion.documentId, locale: contentVersion.locale, name: contentVersion.name, at: contentVersion.publishAt })
        .from(contentVersion)
        .where(and(eq(contentVersion.status, "draft"), isNotNull(contentVersion.publishAt), inArray(contentVersion.documentId, visibleIds)))
        .orderBy(asc(contentVersion.publishAt));
      const expiries = await db
        .select({ documentId: contentVersion.documentId, locale: contentVersion.locale, name: contentVersion.name, at: contentVersion.expireAt })
        .from(contentVersion)
        .where(and(eq(contentVersion.isCurrentPublished, true), isNotNull(contentVersion.expireAt), inArray(contentVersion.documentId, visibleIds)))
        .orderBy(asc(contentVersion.expireAt));
      scheduled = [
        ...goLives.map((g) => ({ documentId: g.documentId, name: g.name, locale: g.locale, action: "publish" as const, at: must(g.at, "publish_at").toISOString() })),
        ...expiries.map((x) => ({ documentId: x.documentId, name: x.name, locale: x.locale, action: "unpublish" as const, at: must(x.at, "expire_at").toISOString() })),
      ]
        .sort((a, b) => a.at.localeCompare(b.at))
        .slice(0, LIST_LIMIT);
    }
      return { scheduled };
    })(),
    (async () => {
    const pageIds = visible.filter((i) => i.kind === "page").map((i) => i.documentId);
    const locales = await db.select().from(locale).where(eq(locale.enabled, true)).orderBy(asc(locale.sortIndex));
    const translation: DashboardData["translation"] = [];
    if (pageIds.length > 0) {
      const variants = await db
        .selectDistinct({ documentId: contentVersion.documentId, locale: contentVersion.locale })
        .from(contentVersion)
        .where(inArray(contentVersion.documentId, pageIds));
      const have = new Map<string, Set<string>>();
      for (const v of variants) {
        const docs = have.get(v.locale) ?? new Set<string>();
        docs.add(v.documentId);
        have.set(v.locale, docs);
      }
      const names = new Map<string, string>();
      const nameRows = await db
        .select({ documentId: contentVersion.documentId, name: contentVersion.name })
        .from(contentVersion)
        .where(inArray(contentVersion.documentId, pageIds))
        .orderBy(asc(contentVersion.id));
      for (const r of nameRows) names.set(r.documentId, r.name);
      for (const l of locales) {
        const missingIds = pageIds.filter((id) => !have.get(l.code)?.has(id));
        translation.push({
          locale: l.code,
          displayName: l.displayName,
          missing: missingIds.length,
          pages: missingIds.slice(0, 10).map((id) => ({ documentId: id, name: names.get(id) ?? id })),
        });
      }
    } else {
      for (const l of locales) translation.push({ locale: l.code, displayName: l.displayName, missing: 0, pages: [] });
    }
      return { translation };
    })(),
    (async () => {
    const trashRows = await db
      .select({ documentId: contentItem.documentId, sectionId: contentItem.sectionId })
      .from(contentItem)
      .where(and(isNotNull(contentItem.deletedAt), eq(contentItem.siteId, ctx.siteId)));
    const trash = trashRows.filter((i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId)).length;
      return { trash };
    })(),
    (async () => {
    // Why: Read from the versions and not content_reference: seeded and imported documents have no reference rows.
    const blockIds = visible.filter((i) => i.kind === "block").map((i) => i.documentId);
    let unusedBlocks = 0;
    let unusedBlocksList: DashboardData["unusedBlocksList"] = [];
    if (blockIds.length > 0) {
      const blockIdSet = new Set(blockIds);
      const used = new Set<string>();
      const collectIds = (node: unknown): void => {
        if (typeof node === "string") {
          if (blockIdSet.has(node)) used.add(node);
        } else if (Array.isArray(node)) {
          for (const n of node) collectIds(n);
        } else if (node && typeof node === "object") {
          for (const v of Object.values(node)) collectIds(v);
        }
      };
      const versions = await db
        .select({ documentId: contentVersion.documentId, status: contentVersion.status, name: contentVersion.name, data: contentVersion.data })
        .from(contentVersion)
        .where(and(inArray(contentVersion.documentId, visibleIds), or(eq(contentVersion.status, "draft"), eq(contentVersion.isCurrentPublished, true))));
      const blockNames = new Map<string, string>();
      for (const v of versions) {
        if (blockIdSet.has(v.documentId)) {
          if (v.status === "draft" || !blockNames.has(v.documentId)) blockNames.set(v.documentId, v.name);
          continue;
        }
        collectIds(v.data);
      }
      const unused = blockIds.filter((id) => !used.has(id));
      unusedBlocks = unused.length;
      unusedBlocksList = unused
        .slice(0, LIST_LIMIT)
        .map((id) => ({ documentId: id, name: blockNames.get(id) ?? id, type: must(byId.get(id), `the content item '${id}'`).type }));
    }
      return { unusedBlocks, unusedBlocksList };
    })(),
    (async () => {
    const usage = await contentTypeUsage(db);
    const typeRows = await db
      .select({
        name: contentType.name,
        displayName: contentType.displayName,
        kind: contentType.kind,
        nestedOnly: sql<boolean>`coalesce((${contentType.definition} ->> 'nestedOnly')::boolean, false)`,
      })
      .from(contentType)
      .where(or(isNull(contentType.siteId), eq(contentType.siteId, ctx.siteId)))
      .orderBy(asc(contentType.name));
    const emptyTypeRows = typeRows.filter((t) => {
      if (t.nestedOnly) return false;
      const u = usage[t.name];
      return !u || (u.items === 0 && u.inlineIn === 0);
    });
    const emptyTypes = emptyTypeRows.length;
    const emptyTypesList = emptyTypeRows
      .slice(0, LIST_LIMIT)
      .map(({ name, displayName, kind }) => ({ name, displayName, kind }));
      return { emptyTypes, emptyTypesList };
    })(),
    (async () => {
    const altWhere = and(eq(asset.siteId, ctx.siteId), sql`${asset.alt} = ''`, sql`${asset.mime} LIKE 'image/%'`, sql`${asset.mime} <> 'image/svg+xml'`);
    const altRows = await db.select({ n: sql<number>`count(*)::int` }).from(asset).where(altWhere);
    const missingAlt = altRows[0]?.n ?? 0;
    const imagesMissingAlt =
      missingAlt > 0
        ? (await db
            .select({ documentId: asset.documentId, url: asset.url, filename: asset.filename })
            .from(asset)
            .where(altWhere)
            .orderBy(desc(asset.createdAt))
            .limit(12))
        : [];
      return { missingAlt, imagesMissingAlt };
    })(),
    (async () => {
    let failingWebhooks: number | null = null;
    if (ctx.permissions.includes("webhook.manage")) {
      const hooks = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(webhook)
        .where(and(eq(webhook.siteId, ctx.siteId), eq(webhook.active, true), isNotNull(webhook.lastAt), sql`(${webhook.lastStatus} IS NULL OR ${webhook.lastStatus} < 200 OR ${webhook.lastStatus} >= 300)`));
      failingWebhooks = hooks[0]?.n ?? 0;
    }
      return { failingWebhooks };
    })(),
  ]);

  return {
    wip,
    wipTotal,
    scheduled,
    translation,
    housekeeping: { trash, unusedBlocks, emptyTypes, missingAlt, failingWebhooks },
    imagesMissingAlt,
    unusedBlocksList,
    emptyTypesList,
  };
}
