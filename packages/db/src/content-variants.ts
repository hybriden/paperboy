import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database, Queryable } from "./client.js";
import { contentVersion } from "./schema.js";

/* ------------------------------ variant state ----------------------------- */

export interface VariantState {
  status: "draft" | "published";
  hasUnpublishedChanges: boolean;
  name: string;
  /** Working data (draft-preferred, like the name) — feeds data.<field> child sorting. Only loaded on request. */
  data?: Record<string, unknown>;
  /** The LIVE version's dates and data — feed the date child sorts, which must
   *  match delivery's public order exactly. Only loaded on request; null when the
   *  variant isn't published. */
  live?: { publishedAt: Date | null; firstPublishedAt: Date | null; data: Record<string, unknown> } | null;
}

/** ORDER BY terms that put a (document, locale)'s WORKING version first: the
 *  draft, else the current published row, else the latest. */
export const workingVersionFirst = [sql`(${contentVersion.status} = 'draft') desc`, desc(contentVersion.isCurrentPublished), desc(contentVersion.versionNumber)];

/**
 * Per-locale published/draft state for MANY documents in ONE query — one row per
 * (document, locale), its working version, so history never crosses the wire.
 * `data` (the JSONB) is fetched only when the caller sorts by a data field.
 */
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
      // The chosen row is the draft when one exists, which hides whether a published row also does.
      hasPublished: sql<boolean>`bool_or(${contentVersion.isCurrentPublished}) over (${variant})`,
      data: withData ? contentVersion.data : sql<null>`null`,
      // The live row's columns, read beside the working row in the same pass.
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

/** A timestamp from a raw sql`` select (a string from the driver), as a Date. */
const asDate = (v: string | Date | null): Date | null => (v == null ? null : new Date(v));

export async function nextVersionNumber(db: Queryable, documentId: string, loc: string): Promise<number> {
  const rows = await db
    .select({ m: sql<number>`coalesce(max(${contentVersion.versionNumber}),0)::int` })
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)));
  return (rows[0]?.m ?? 0) + 1;
}

/**
 * The newest version row across ALL locales — the fork base when the target
 * locale has no version yet, so a new locale inherits name/slug instead of
 * materialising as "Untitled".
 */
export async function latestVersionAnyLocale(db: Queryable, documentId: string) {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId))
    .orderBy(desc(contentVersion.createdAt), desc(contentVersion.id))
    .limit(1);
  return rows[0] ?? null;
}

/** The highest-versionNumber row for a variant, regardless of status. */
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
