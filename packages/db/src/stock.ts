import {
  type AssetSourceMeta,
  type StockProvider,
  type StockProviderName,
  STOCK_PROVIDERS,
  type StockSearchResult,
  getStockProvider,
  sniffUpload,
} from "@paperboy/shared";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { type AssetRecord, findAssetBySource, insertAsset, updateAssetAlt } from "./assets.js";
import type { Database } from "./client.js";
import { AppError, Errors } from "./errors.js";
import { isRecord, oneOf } from "./narrow.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { siteSetting } from "./schema.js";
import { decryptSecret, encryptSecret } from "./totp.js";

const STOCK_KEY = "stockImageProvider";
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

interface StoredStockConfig {
  provider: StockProviderName;
  apiKey?: { cipher: string };
}

export async function getStoredStockConfig(
  db: Database,
): Promise<{ provider: StockProviderName; apiKey: string | null; undecryptable: boolean } | null> {
  const v = await getStoredStockConfigRaw(db);
  if (!v) return null;
  let apiKey: string | null = null;
  let undecryptable = false;
  if (v.apiKey?.cipher) {
    try {
      apiKey = decryptSecret(v.apiKey.cipher, "stock.key");
    } catch {
      undecryptable = true;
    }
  }
  return { provider: v.provider, apiKey, undecryptable };
}

export async function setStockConfig(
  db: Database,
  ctx: AccessContext,
  input: { provider?: string; apiKey?: string | null },
): Promise<void> {
  requirePermission(ctx, "user.manage");
  const current: StoredStockConfig = (await getStoredStockConfigRaw(db)) ?? { provider: "unsplash" };
  if (input.provider !== undefined) {
    const provider = oneOf(STOCK_PROVIDERS, input.provider);
    if (!provider) {
      throw Errors.badRequest(`Unknown stock provider "${input.provider}" — supported: ${STOCK_PROVIDERS.join(", ")}`);
    }
    current.provider = provider;
  }
  if (input.apiKey !== undefined) {
    const key = input.apiKey?.trim();
    current.apiKey = key ? { cipher: encryptSecret(key, "stock.key") } : undefined;
  }
  if (!current.apiKey) {
    await db.delete(siteSetting).where(eq(siteSetting.key, STOCK_KEY));
    return;
  }
  await db
    .insert(siteSetting)
    .values({ key: STOCK_KEY, value: current, updatedAt: new Date() })
    .onConflictDoUpdate({ target: siteSetting.key, set: { value: current, updatedAt: new Date() } });
}

async function getStoredStockConfigRaw(db: Database): Promise<StoredStockConfig | null> {
  const rows = await db.select().from(siteSetting).where(eq(siteSetting.key, STOCK_KEY)).limit(1);
  const v = rows[0]?.value;
  if (!isRecord(v)) return null;
  const provider = oneOf(STOCK_PROVIDERS, v.provider);
  if (!provider) return null;
  return isRecord(v.apiKey) && typeof v.apiKey.cipher === "string" ? { provider, apiKey: { cipher: v.apiKey.cipher } } : { provider };
}

export async function resolveStockProvider(
  db: Database,
  envKey?: string,
): Promise<{ provider: StockProvider; apiKey: string; source: "db" | "env" } | null> {
  const stored = await getStoredStockConfig(db);
  if (stored?.apiKey) {
    const provider = getStockProvider(stored.provider);
    if (provider) return { provider, apiKey: stored.apiKey, source: "db" };
  }
  const unsplash = getStockProvider("unsplash");
  return envKey && unsplash ? { provider: unsplash, apiKey: envKey, source: "env" } : null;
}

const UNCONFIGURED = "No stock image provider is configured. Add an Unsplash access key in Settings → Stock images (or set UNSPLASH_ACCESS_KEY).";

async function fromProvider<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(502, "stock_provider_error", err instanceof Error ? err.message : String(err));
  }
}

export async function searchStockImages(
  db: Database,
  ctx: AccessContext,
  query: string,
  envKey?: string,
): Promise<StockSearchResult[]> {
  requirePermission(ctx, "content.read");
  const active = await resolveStockProvider(db, envKey);
  if (!active) throw Errors.badRequest(UNCONFIGURED);
  return fromProvider(active.provider.search(query, { apiKey: active.apiKey }));
}

export async function importStockImage(
  db: Database,
  ctx: AccessContext,
  input: { providerId: string; alt?: string },
  io: { save: (fileName: string, buf: Buffer) => Promise<{ relativePath: string }>; envKey?: string },
): Promise<AssetRecord> {
  requirePermission(ctx, "content.create");
  const active = await resolveStockProvider(db, io.envKey);
  if (!active) throw Errors.badRequest(UNCONFIGURED);

  const resolved = await fromProvider(active.provider.resolve(input.providerId, { apiKey: active.apiKey }));

  const existing = await findAssetBySource(db, ctx, resolved.sourceMeta.provider, resolved.sourceMeta.providerId);
  if (existing) {
    const alt = input.alt?.slice(0, 300);
    if (alt !== undefined && alt !== existing.alt) return updateAssetAlt(db, ctx, existing.documentId, alt);
    return existing;
  }

  const host = new URL(resolved.downloadUrl).hostname;
  if (!active.provider.isDownloadHostAllowed(host)) {
    throw Errors.badRequest(`Stock image download blocked: unexpected host "${host}" for provider ${active.provider.displayName}`);
  }

  const buf = await downloadBytes(resolved.downloadUrl, active.provider.displayName, (h) => active.provider.isDownloadHostAllowed(h));
  const sniff = sniffUpload(buf);
  if (!sniff || !sniff.mime.startsWith("image/")) {
    throw new AppError(415, "unsupported_media", `${active.provider.displayName} returned a file that is not a supported image (PNG, JPEG, GIF, WEBP) — try a different photo.`);
  }

  const documentId = nanoid(24);
  const { relativePath } = await io.save(`${documentId}.${sniff.ext}`, buf);
  return insertAsset(db, ctx, {
    documentId,
    filename: `${sourceSlug(resolved.sourceMeta)}.${sniff.ext}`,
    mime: sniff.mime,
    size: buf.length,
    relativePath,
    alt: (input.alt ?? resolved.alt).slice(0, 300),
    sourceMeta: resolved.sourceMeta,
  });
}

function sourceSlug(meta: AssetSourceMeta): string {
  return `${meta.provider}-${meta.providerId}`.replace(/[^a-zA-Z0-9._-]/g, "");
}

// Why: Redirects are followed by hand: an allowed host could otherwise send the server to an internal address.
export async function downloadBytes(
  url: string,
  providerName: string,
  isHostAllowed: (hostname: string) => boolean,
): Promise<Buffer> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  try {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      if (!isHostAllowed(new URL(current).hostname)) {
        throw Errors.badRequest(`${providerName} image download blocked: untrusted redirect host "${new URL(current).hostname}".`);
      }
      const res = await fetch(current, { signal: ac.signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) throw Errors.badRequest(`${providerName} image download failed (redirect without a location).`);
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) throw Errors.badRequest(`${providerName} image download failed (${res.status}) — try again or pick a different photo.`);
      const tooLarge = () => new AppError(413, "too_large", `${providerName} image is larger than the 5 MB asset limit — pick a different photo.`);
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_IMPORT_BYTES) throw tooLarge();
      const body: ReadableStream<Uint8Array> | null = res.body;
      const reader = body?.getReader();
      if (!reader) return Buffer.alloc(0);
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_IMPORT_BYTES) {
          ac.abort();
          throw tooLarge();
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    }
    throw Errors.badRequest(`${providerName} image download failed (too many redirects).`);
  } finally {
    clearTimeout(timer);
  }
}
