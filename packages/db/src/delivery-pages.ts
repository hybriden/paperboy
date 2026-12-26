import type { PublicPageEntry } from "@paperboy/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "./client.js";
import { DeliveryCtx, fillNonLocalizedFields, type ItemRow, type Perspective, urlPathOf, variantRow } from "./delivery-resolve.js";
import { contentItem, locale } from "./schema.js";

/** llms.txt description candidates, most editorial first. Gated per type by
 *  delivery visibility below — a type that marks e.g. `summary` private never
 *  leaks it into the page inventory. (metaDescription is in the reserved SEO
 *  group, always public on pages.) */
const PAGE_DESCRIPTION_FIELDS = ["teaserText", "metaDescription", "summary", "intro"] as const;

/**
 * The public page inventory: every PAGE visible in this perspective, one row
 * per genuine (page, locale) variant, with its urlPath — the primitive
 * sitemap.xml / llms.txt / robots.txt generation builds on (and useful to any
 * frontend building its own). Chokepoint rules apply unchanged: visibility and
 * paths come from the same variantRow/urlPathOf walk as every delivery read
 * (a draft ancestor hides the whole subtree in the published perspective),
 * locale-FALLBACK variants are not listed (only real ones — no duplicate URLs),
 * and the description honours per-type field visibility.
 */
/**
 * The PUBLISHED urlPath of every genuine (page, locale) variant — of the given
 * pages, or of every page in the site. The lean half of deliveryPages (no
 * descriptions, no noIndex), for redirects: resolving a page target to its live
 * URL, and noticing when publishing or moving a page changed its URL. Same
 * chokepoint walk, so it agrees with what delivery actually serves.
 */
/**
 * Record the rows a page listing already read (same filter as ctx.item(): this
 * site, not deleted). A page's ancestors are pages of the same site, so the
 * listing holds every chain urlPathOf walks: it used to run one recursive
 * query per page and locale (~100 in a row for a sitemap of 50 pages).
 */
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
      // Genuine variants only: a locale served via FALLBACK would list the same
      // page again under another locale prefix — a duplicate, not a translation.
      if (!variant || variant.usedLocale !== code) continue;
      const urlPath = await urlPathOf(ctx, perspective, it.documentId, code);
      if (!urlPath) continue;
      let pub = publicFieldsByType.get(it.type);
      if (!pub) {
        const def = await ctx.type(it.type);
        pub = new Set(def ? def.fields.filter((f) => f.delivery === "public").map((f) => f.name) : []);
        publicFieldsByType.set(it.type, pub);
      }
      // noIndex is localized:false but stored per locale-version; fill it (and any
      // other shared field) from a sibling variant, exactly as resolveContent
      // does, so a flag set on one locale is not lost on another — which would
      // advertise, in sitemap.xml/llms.txt, a path the CMS marks noindex.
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
