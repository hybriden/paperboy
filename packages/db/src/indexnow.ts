import { eq } from "drizzle-orm";
import { LocalePrefix, normalizePath, parseSeoFilesConfig, sitePath, trimTrailingSlashes } from "@paperboy/shared";
import type { Database } from "./client.js";
import { deliveryPages } from "./delivery-pages.js";
import { site } from "./schema.js";

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const FLUSH_AFTER_MS = 10_000;
const MAX_URLS_PER_REQUEST = 10_000;

const pending = new Map<string, Set<string>>();
let scheduled = false;

export function queueIndexNow(db: Database, siteId: string, paths: Iterable<string>): void {
  const set = pending.get(siteId) ?? new Set<string>();
  for (const p of paths) set.add(p);
  if (set.size === 0) return;
  pending.set(siteId, set);
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => void flushIndexNow(db), FLUSH_AFTER_MS).unref();
}

export async function flushIndexNow(db: Database): Promise<void> {
  scheduled = false;
  const batch = [...pending];
  pending.clear();
  for (const [siteId, paths] of batch) {
    try {
      await submitSite(db, siteId, paths);
    } catch (err) {
      console.error(`[paperboy] IndexNow submission failed for site ${siteId}:`, err);
    }
  }
}

async function submitSite(db: Database, siteId: string, paths: Set<string>): Promise<void> {
  const row = (await db.select().from(site).where(eq(site.id, siteId)).limit(1))[0];
  const key = parseSeoFilesConfig(row?.seoFiles).indexNowKey;
  if (!row?.canonicalBaseUrl || !key) return;
  const scheme = { localePrefix: LocalePrefix.catch("always").parse(row.localePrefix), defaultLocale: row.defaultLocale };
  const { pages } = await deliveryPages(db, "published", siteId);
  const noIndex = new Set(pages.filter((p) => p.noIndex).map((p) => normalizePath(sitePath(p.urlPath, p.locale, scheme))));
  const base = trimTrailingSlashes(row.canonicalBaseUrl);
  const urls = [...paths].filter((p) => !noIndex.has(normalizePath(p))).map((p) => new URL(`${base}${p}`).href);
  const host = new URL(base).host;
  for (let i = 0; i < urls.length; i += MAX_URLS_PER_REQUEST) {
    const res = await fetch(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key, keyLocation: `${base}/indexnow.txt`, urlList: urls.slice(i, i + MAX_URLS_PER_REQUEST) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) console.error(`[paperboy] IndexNow answered ${res.status} for site ${siteId}: ${(await res.text()).slice(0, 200)}`);
  }
}
