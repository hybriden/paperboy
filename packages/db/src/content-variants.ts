import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database, Queryable } from "./client.js";
import { contentVersion } from "./schema.js";

export interface VariantState {
  status: "draft" | "published";
  hasUnpublishedChanges: boolean;
  name: string;
  data?: Record<string, unknown>;
  live?: { publishedAt: Date | null; firstPublishedAt: Date | null; data: Record<string, unknown> } | null;
}

export const workingVersionFirst = [sql`(${contentVersion.status} = 'draft') desc`, desc(contentVersion.isCurrentPublished), desc(contentVersion.versionNumber)];

export async function variantStatesBatch(
  db: Database,
  documentIds: string[],
  withData = false,
  withLive = false,
): Promise<Map<string, Record<string, VariantState>>> {
  const out = new Map<string, Record<string, VariantState>>();
  if (!documentIds.length) return out;
  const variant = sql`partition by ${contentVersion.documentId}, ${contentVersion.locale}`;
  const rows = await db
    .selectDistinctOn([contentVersion.documentId, contentVersion.locale], {
      documentId: contentVersion.documentId,
      locale: contentVersion.locale,
      name: contentVersion.name,
      status: contentVersion.status,
      hasPublished: sql<boolean>`bool_or(${contentVersion.isCurrentPublished}) over (${variant})`,
      data: withData ? contentVersion.data : sql<null>`null`,
      livePublishedAt: withLive ? sql<string | null>`max(${contentVersion.publishedAt}) filter (where ${contentVersion.isCurrentPublished}) over (${variant})` : sql<null>`null`,
      liveFirstPublishedAt: withLive ? sql<string | null>`max(${contentVersion.firstPublishedAt}) filter (where ${contentVersion.isCurrentPublished}) over (${variant})` : sql<null>`null`,
      liveData: withLive
        ? sql<Record<string, unknown> | null>`first_value(case when ${contentVersion.isCurrentPublished} then ${contentVersion.data} end) over (${variant} order by ${contentVersion.isCurrentPublished} desc)`
        : sql<null>`null`,
    })
    .from(contentVersion)
    .where(inArray(contentVersion.documentId, documentIds))
    .orderBy(contentVersion.documentId, contentVersion.locale, ...workingVersionFirst);
  for (const r of rows) {
    let byLocale = out.get(r.documentId);
    if (!byLocale) {
      byLocale = {};
      out.set(r.documentId, byLocale);
    }
    byLocale[r.locale] = {
      status: r.hasPublished ? "published" : "draft",
      hasUnpublishedChanges: r.status === "draft",
      name: r.name,
      ...(withData && r.data ? { data: r.data } : {}),
      ...(withLive
        ? {
            live: r.hasPublished
              ? { publishedAt: asDate(r.livePublishedAt), firstPublishedAt: asDate(r.liveFirstPublishedAt), data: (r.liveData ?? {}) }
              : null,
          }
        : {}),
    };
  }
  return out;
}

const asDate = (v: string | Date | null): Date | null => (v == null ? null : new Date(v));

export async function nextVersionNumber(db: Queryable, documentId: string, loc: string): Promise<number> {
  const rows = await db
    .select({ m: sql<number>`coalesce(max(${contentVersion.versionNumber}),0)::int` })
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)));
  return (rows[0]?.m ?? 0) + 1;
}

export async function latestVersionAnyLocale(db: Queryable, documentId: string) {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId))
    .orderBy(desc(contentVersion.createdAt), desc(contentVersion.id))
    .limit(1);
  return rows[0] ?? null;
}

export async function latestVersion(db: Queryable, documentId: string, loc: string) {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber))
    .limit(1);
  return rows[0] ?? null;
}

export async function currentPublished(db: Queryable, documentId: string, loc: string) {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(
      and(
        eq(contentVersion.documentId, documentId),
        eq(contentVersion.locale, loc),
        eq(contentVersion.isCurrentPublished, true),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}
