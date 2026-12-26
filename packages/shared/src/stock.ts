import { z } from "zod";

export const STOCK_PROVIDERS = ["unsplash"] as const;
export type StockProviderName = (typeof STOCK_PROVIDERS)[number];

export const AssetSourceMeta = z.object({
  provider: z.string(),
  providerId: z.string(),
  credit: z.string(),
  creditUrl: z.string(),
  sourceUrl: z.string(),
  providerName: z.string(),
});
export type AssetSourceMeta = z.infer<typeof AssetSourceMeta>;

export const StockSearchResult = z.object({
  id: z.string(),
  description: z.string(),
  thumbUrl: z.string(),
  width: z.number(),
  height: z.number(),
  credit: z.string(),
  creditUrl: z.string(),
  sourceUrl: z.string(),
});
export type StockSearchResult = z.infer<typeof StockSearchResult>;

export interface StockResolvedImage {
  downloadUrl: string;
  alt: string;
  sourceMeta: AssetSourceMeta;
}

export interface StockProvider {
  name: StockProviderName;
  displayName: string;
  search(query: string, opts: { apiKey: string; page?: number; perPage?: number }): Promise<StockSearchResult[]>;
  resolve(id: string, opts: { apiKey: string }): Promise<StockResolvedImage>;
  isDownloadHostAllowed(hostname: string): boolean;
}

const TIMEOUT_MS = 15_000;

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

const UTM = "utm_source=paperboy&utm_medium=referral";

function unsplashError(action: string, status: number): Error {
  if (status === 401) return new Error(`Unsplash ${action} failed (401): the access key was rejected — check the key in Settings → Stock images (or UNSPLASH_ACCESS_KEY).`);
  if (status === 403) return new Error(`Unsplash ${action} failed (403): rate limit reached (demo keys allow 50 requests/hour) — wait for the window to reset or upgrade the Unsplash app to production.`);
  if (status === 404) return new Error(`Unsplash ${action} failed (404): photo not found — use an id returned by a stock image search.`);
  return new Error(`Unsplash ${action} failed (${status}) — try again; if it persists, check https://status.unsplash.com.`);
}

const UnsplashPhoto = z.object({
  id: z.string(),
  description: z.string().nullish(),
  alt_description: z.string().nullish(),
  width: z.number(),
  height: z.number(),
  urls: z.object({ regular: z.string(), small: z.string() }),
  links: z.object({ html: z.string(), download_location: z.string() }),
  user: z.object({ name: z.string(), links: z.object({ html: z.string() }) }),
});
type UnsplashPhoto = z.infer<typeof UnsplashPhoto>;
const UnsplashSearch = z.object({ results: z.array(UnsplashPhoto).nullish() });

async function readUnsplash<T>(res: Response, schema: z.ZodType<T>, action: string): Promise<T> {
  const parsed = schema.safeParse(await res.json());
  if (parsed.success) return parsed.data;
  const where = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
  throw new Error(`Unsplash ${action} returned an unexpected response (at ${where || "the top level"}) — try again; if it persists, check https://status.unsplash.com.`);
}

function unsplashHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Client-ID ${apiKey}`, "Accept-Version": "v1" };
}

function photoMeta(p: UnsplashPhoto): AssetSourceMeta {
  return {
    provider: "unsplash",
    providerId: p.id,
    credit: p.user.name,
    creditUrl: `${p.user.links.html}?${UTM}`,
    sourceUrl: `${p.links.html}?${UTM}`,
    providerName: "Unsplash",
  };
}

const unsplash: StockProvider = {
  name: "unsplash",
  displayName: "Unsplash",

  async search(query, { apiKey, page = 1, perPage = 24 }) {
    const qs = new URLSearchParams({
      query,
      page: String(page),
      per_page: String(perPage),
      content_filter: "high",
    });
    const res = await fetchWithTimeout(`https://api.unsplash.com/search/photos?${qs.toString()}`, { headers: unsplashHeaders(apiKey) });
    if (!res.ok) throw unsplashError("search", res.status);
    const { results } = await readUnsplash(res, UnsplashSearch, "search");
    return (results ?? []).map((p) => {
      const meta = photoMeta(p);
      return {
        id: p.id,
        description: p.alt_description ?? p.description ?? "",
        thumbUrl: p.urls.small,
        width: p.width,
        height: p.height,
        credit: meta.credit,
        creditUrl: meta.creditUrl,
        sourceUrl: meta.sourceUrl,
      };
    });
  },

  async resolve(id, { apiKey }) {
    const res = await fetchWithTimeout(`https://api.unsplash.com/photos/${encodeURIComponent(id)}`, { headers: unsplashHeaders(apiKey) });
    if (!res.ok) throw unsplashError("photo lookup", res.status);
    const p = await readUnsplash(res, UnsplashPhoto, "photo lookup");
    // Why: The Unsplash API terms require this call on import, but its failure must not fail the import.
    void fetchWithTimeout(p.links.download_location, { headers: unsplashHeaders(apiKey) }).catch(() => undefined);
    return {
      downloadUrl: p.urls.regular,
      alt: p.alt_description ?? p.description ?? "",
      sourceMeta: photoMeta(p),
    };
  },

  isDownloadHostAllowed(hostname) {
    return hostname === "unsplash.com" || hostname.endsWith(".unsplash.com");
  },
};

const providers: Record<StockProviderName, StockProvider> = { unsplash };

export function getStockProvider(name: string): StockProvider | null {
  return (providers as Record<string, StockProvider>)[name] ?? null;
}

// Why: The declared type and extension come from the sender, so only the bytes can be trusted.
export function sniffUpload(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: "png", mime: "image/png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { ext: "gif", mime: "image/gif" };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (buf.toString("ascii", 0, 5) === "%PDF-") return { ext: "pdf", mime: "application/pdf" };
  return null;
}
