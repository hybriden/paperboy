import {
  deliveryGetById,
  deliveryGetByPath,
  deliveryGetBySlug,
  deliveryGlobal,
  deliveryList,
  deliverySearch,
  deliveryStartPage,
  resolveDefaultLocale,
} from "@paperboy/db";
import { z } from "zod";
import { ctx, db, needDelivery, persp } from "../session.js";
import { tool } from "../registry.js";
import { loc } from "../args.js";

const POPULATE_ARG = z.number().min(0).max(4).optional().describe("How many levels of references and shared blocks to resolve inline, 0-4 (default 0: references stay as ids).");
const PREVIEW_ARG = z.boolean().optional().describe("true = read the latest drafts as the preview pane shows them (needs site-wide read access). Default false: published content only, exactly what visitors get.");
const delv = { locale: loc, populate: POPULATE_ARG, preview: PREVIEW_ARG };
const deliveryLocale = async (locale?: string) => locale ?? (await resolveDefaultLocale(db, ctx().siteId));

export function registerDeliveryTools(): void {
  /* ------------------------------ delivery (read) ------------------------ */
  tool(
    "delivery_get", "content.read",
    "Read ONE item exactly as the website receives it from the public Delivery API — the way to check what visitors see. " +
      "Name it by exactly one of: path (a page's URL, e.g. '/blog/my-post' — the usual choice), documentId, slug, global (a singleton's type, e.g. 'SiteHeader'), or start:true (the page served at /). " +
      "Returns published content only (unless preview), private fields removed, plus computed urlPath, fieldTypes and SEO metadata on pages — or null when nothing matches. " +
      "To read a draft for editing use get_content; for many items use delivery_list or delivery_search.",
    {
      path: z.string().optional().describe("A page's URL path without the locale prefix, e.g. '/blog/my-post'."),
      documentId: z.string().optional().describe("The item's documentId."),
      slug: z.string().optional().describe("Last URL segment, e.g. 'about-us'. Unique only among siblings — prefer path."),
      global: z.string().optional().describe("Content type of a global singleton (header, footer…), e.g. 'SiteHeader'. Find them with list_content {kind:'global'}."),
      start: z.boolean().optional().describe("true = the site's start page (set with set_start_page)."),
      ...delv,
    },
    async ({ path, documentId, slug, global, start, locale, populate, preview }) => {
      const given = Object.entries({ path, documentId, slug, global, start }).filter(([, v]) => v !== undefined && v !== false);
      if (given.length !== 1) {
        throw new Error(
          `Name the item by exactly ONE of path, documentId, slug, global or start:true (got ${given.length ? given.map(([k]) => k).join(" + ") : "none"}). Example: {"path": "/blog/my-post"}`,
        );
      }
      needDelivery(preview);
      const p = persp(preview);
      const site = ctx().siteId;
      const l = await deliveryLocale(locale);
      if (path !== undefined) return deliveryGetByPath(db, p, site, path.split("/").filter(Boolean), l, populate);
      if (documentId !== undefined) return deliveryGetById(db, p, site, documentId, l, populate);
      if (slug !== undefined) return deliveryGetBySlug(db, p, site, slug, l, populate);
      if (global !== undefined) return deliveryGlobal(db, p, site, global, l);
      return deliveryStartPage(db, p, site, l, populate);
    },
  );
  tool(
    "delivery_list", "content.read",
    "List the published content of one type as the website receives it (e.g. every BlogPost for a listing page), to check what a frontend's list shows. Pages with limit/offset (total tells you how many exist), sorts by sort, and filters on exact data-field values; without sort it follows the parent's declared child order. Private fields are removed. Returns { items, total }. To find items by words use delivery_search; for one item, delivery_get; to edit, list_content.",
    {
      type: z.string().describe("Content type name, e.g. 'BlogPost'."),
      ...delv,
      limit: z.number().int().min(1).max(500).optional().describe("Page size, 1-500."),
      offset: z.number().int().min(0).optional().describe("Items to skip, for paging."),
      sort: z.string().optional().describe("name | createdAt (made in the CMS) | publishedAt (first published, or the type's datePublished field) | modifiedAt (last published change) | data.<field>; prefix - for descending, e.g. -publishedAt for newest first"),
      filter: z.record(z.string(), z.string()).optional().describe("Equality filters on data fields, e.g. {\"author\": \"Jane\"}"),
    },
    async ({ type, locale, populate, preview, limit, offset, sort, filter }) => { needDelivery(preview); return deliveryList(db, persp(preview), ctx().siteId, type, (await deliveryLocale(locale)), populate, undefined, { limit, offset, sort, filter }); });
  tool(
    "delivery_search", "content.read",
    "Full-text search over the website's pages (item names + public field text) in one locale, as a site search box would: words are stemmed in the locale's language and the last word also matches as a prefix; published only (unless preview), private fields never matched or returned. Pages only unless type is given. Best match first, 20 results by default (limit up to 100). Returns { items, total }. To list every item of a type use delivery_list; to find content for editing, list_content or list_tree are usually faster.",
    { query: z.string().min(1).max(200).describe("Words to search for, e.g. 'pricing plans'."), type: z.string().optional().describe("Only return items of this content type (any kind, blocks included); omitted = pages only."), locale: loc, limit: z.number().int().min(1).max(100).optional().describe("Max results, 1-100."), preview: PREVIEW_ARG },
    async ({ query, type, locale, limit, preview }) => { needDelivery(preview); return deliverySearch(db, persp(preview), ctx().siteId, query, (await deliveryLocale(locale)), type, limit); });
}
