import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { sniffUpload } from "@paperboy/shared";
import { and, eq, gt, lt } from "drizzle-orm";
import { nanoid } from "nanoid";
import { type AssetRecord, MEDIA_PREFIX, insertAsset } from "./assets.js";
import { getAccessContext } from "./auth-store.js";
import type { Database } from "./client.js";
import { AppError, Errors } from "./errors.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { uploadLink } from "./schema.js";
import { assertPublicHttpUrl, pinnedLookup } from "./webhooks.js";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const UNSUPPORTED = "Only PNG, JPEG, GIF, WEBP images or PDF documents are allowed";
const LINK_TTL_MS = 15 * 60_000;

export type SaveUpload = (fileName: string, buf: Buffer) => Promise<{ relativePath: string }>;

export function saveToUploadsDir(uploadsDir: string): SaveUpload {
  return async (fileName, buf) => {
    await mkdir(uploadsDir, { recursive: true });
    await writeFile(join(uploadsDir, fileName), buf);
    return { relativePath: `${MEDIA_PREFIX}/${fileName}` };
  };
}

export const tooLarge = () => new AppError(413, "too_large", "Max file size is 5 MB");

export async function storeUploadedAsset(
  db: Database,
  ctx: AccessContext,
  input: { buf: Buffer; filename?: string; alt?: string },
  save: SaveUpload,
): Promise<AssetRecord> {
  requirePermission(ctx, "content.create");
  if (input.buf.length > MAX_UPLOAD_BYTES) throw tooLarge();
  const sniff = sniffUpload(input.buf);
  if (!sniff) throw new AppError(415, "unsupported_media", UNSUPPORTED);
  const documentId = nanoid(24);
  const { relativePath } = await save(`${documentId}.${sniff.ext}`, input.buf);
  return insertAsset(db, ctx, {
    documentId,
    filename: (input.filename ?? "").replace(/[\p{Cc}/\\]/gu, "").slice(0, 255) || "file",
    mime: sniff.mime,
    size: input.buf.length,
    relativePath,
    alt: input.alt?.slice(0, 300),
  });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createUploadLink(db: Database, ctx: AccessContext): Promise<{ token: string; expiresAt: Date }> {
  requirePermission(ctx, "content.create");
  const token = `upl_${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  await db.delete(uploadLink).where(lt(uploadLink.expiresAt, new Date()));
  await db.insert(uploadLink).values({ tokenHash: sha256(token), userId: ctx.userId, siteId: ctx.siteId, expiresAt });
  return { token, expiresAt };
}

export async function resolveUploadLink(db: Database, token: string): Promise<AccessContext | null> {
  const rows = await db
    .select()
    .from(uploadLink)
    .where(and(eq(uploadLink.tokenHash, sha256(token)), gt(uploadLink.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  return row ? getAccessContext(db, row.userId, row.siteId) : null;
}

function getPinned(url: string, addresses: string[], signal: AbortSignal): Promise<IncomingMessage> {
  const u = new URL(url);
  const request = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(u, { method: "GET", signal, lookup: pinnedLookup(addresses) }, resolve);
    req.on("error", reject);
    req.end();
  });
}

// Why: Each hop is checked and connects to the vetted address, or a redirect or new DNS answer could reach an internal host.
export async function fetchPublicFile(
  url: string,
  assertAllowed: (url: string) => Promise<string[]> = (u) => assertPublicHttpUrl(u, "Image URL"),
): Promise<{ buf: Buffer; filename: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15_000);
  try {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      const res = await getPinned(current, await assertAllowed(current), ac.signal);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        const location = res.headers.location;
        if (!location) throw Errors.badRequest(`Downloading ${url} failed: redirect without a location`);
        current = new URL(location, current).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        throw Errors.badRequest(`Downloading ${url} failed (HTTP ${status}) — check that the URL is public and points straight at the file`);
      }
      if (Number(res.headers["content-length"]) > MAX_UPLOAD_BYTES) {
        res.destroy();
        throw tooLarge();
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res as AsyncIterable<Buffer>) {
        total += chunk.length;
        if (total > MAX_UPLOAD_BYTES) {
          res.destroy();
          throw tooLarge();
        }
        chunks.push(chunk);
      }
      return { buf: Buffer.concat(chunks), filename: new URL(current).pathname.split("/").pop() ?? "" };
    }
    throw Errors.badRequest(`Downloading ${url} failed: too many redirects`);
  } finally {
    clearTimeout(timer);
  }
}

export async function importAssetFromUrl(
  db: Database,
  ctx: AccessContext,
  input: { url: string; filename?: string; alt?: string },
  save: SaveUpload,
  fetchFile: (url: string) => Promise<{ buf: Buffer; filename: string }> = fetchPublicFile,
): Promise<AssetRecord> {
  requirePermission(ctx, "content.create");
  const file = await fetchFile(input.url);
  return storeUploadedAsset(db, ctx, { buf: file.buf, filename: input.filename ?? file.filename, alt: input.alt }, save);
}
