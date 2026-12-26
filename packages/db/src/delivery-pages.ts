import type { PublicPageEntry } from "@paperboy/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "./client.js";
import { DeliveryCtx, fillNonLocalizedFields, type ItemRow, type Perspective, urlPathOf, variantRow } from "./delivery-resolve.js";
import { contentItem, locale } from "./schema.js";

const PAGE_DESCRIPTION_FIELDS = ["teaserText", "metaDescription", "summary", "intro"] as const;

function rememberItems(ctx: DeliveryCtx, items: Array<ItemRow & { documentId: string }>): void {
  for (const { documentId, ...item } of items) if (!ctx.items.has(documentId)) ctx.items.set(documentId, item);
}

export async function publishedPagePaths(
  db: Database,
  siteId: string,
  documentIds?: string[],
): Promise<{ documentId: string; locale: string; urlPath: string }[]> {
  if (documentIds && documentIds.length === 0) return [];
  const ctx = new DeliveryCtx(db, siteId);
  const locales = await db.select({ code: locale.code }).from(locale).where(eq(locale.enabled, true)).orderBy(asc(locale.sortIndex));
  const conditions = [isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId), eq(contentItem.kind, "page")];
  if (documentIds) conditions.push(inArray(contentItem.documentId, documentIds));
  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
    .from(contentItem)
    .where(and(...conditions));
  rememberItems(ctx, items);
  await ctx.primeVersions(items.map((i) => i.documentId), "published");
  const out: { documentId: string; locale: string; urlPath: string }[] = [];
  for (const { code } of locales) {
    for (const it of items) {
      const variant = await variantRow(ctx, "published", it.documentId, code);
      if (!variant || variant.usedLocale !== code) continue;
      const urlPath = await urlPathOf(ctx, "published", it.documentId, code);
      if (urlPath) out.push({ documentId: it.documentId, locale: code, urlPath });
    }
  }
  return out;
}

function pageDescription(data: Record<string, unknown>, publicFields: Set<string>): string | undefined {
  for (const key of PAGE_DESCRIPTION_FIELDS) {
    const v = data[key];
    if (publicFields.has(key) && typeof v === "string" && v.trim()) return v.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  return undefined;
}

export async function deliveryPages(
  db: Database,
  perspective: Perspective,
  siteId: string,
): Promise<{ pages: PublicPageEntry[]; cv: number }> {
  const ctx = new DeliveryCtx(db, siteId);
  const locales = await db.select({ code: locale.code }).from(locale).where(eq(locale.enabled, true)).orderBy(asc(locale.sortIndex));
  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type, kind: contentItem.kind, parentId: contentItem.parentId })
    .from(contentItem)
    .where(and(isNull(contentItem.deletedAt), eq(contentItem.siteId, siteId), eq(contentItem.kind, "page")))
    .orderBy(asc(contentItem.sortIndex), asc(contentItem.id));
  rememberItems(ctx, items);
  await ctx.primeVersions(items.map((i) => i.documentId), perspective);

  const publicFieldsByType = new Map<string, Set<string>>();
  const pages: PublicPageEntry[] = [];
  let cv = 0;
  for (const { code } of locales) {
    for (const it of items) {
      const variant = await variantRow(ctx, perspective, it.documentId, code);
      if (!variant || variant.usedLocale !== code) continue;
      const urlPath = await urlPathOf(ctx, perspective, it.documentId, code);
      if (!urlPath) continue;
      let pub = publicFieldsByType.get(it.type);
      if (!pub) {
        const def = await ctx.type(it.type);
        pub = new Set(def ? def.fields.filter((f) => f.delivery === "public").map((f) => f.name) : []);
        publicFieldsByType.set(it.type, pub);
      }
      // Why: noIndex may be stored on another locale's version only; without this the sitemap lists a page marked noindex.
      const data = await fillNonLocalizedFields(ctx, perspective, it.documentId, it.type, variant.row.data, variant.usedLocale, code);
      const description = pageDescription(data, pub);
      cv = Math.max(cv, variant.row.cv);
      pages.push({
        documentId: it.documentId,
        type: it.type,
        name: variant.row.name,
        locale: code,
        urlPath,
        lastmod: (variant.row.publishedAt ?? variant.row.createdAt).toISOString(),
        noIndex: data.noIndex === true,
        ...(description ? { description } : {}),
      });
    }
  }
  return { pages, cv };
}
