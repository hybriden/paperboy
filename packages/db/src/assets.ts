import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { AssetSourceMeta } from "@paperboy/shared";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { asset } from "./schema.js";
import { announceDeliveryChange } from "./webhooks.js";

export const MEDIA_PREFIX = "/api/v1/media";

export function mediaBase(): string {
  return process.env.MEDIA_PUBLIC_BASE ?? "";
}

export function absoluteAssetUrl(path: string): string {
  if (!path) return path;
  return /^https?:\/\//.test(path) ? path : `${mediaBase()}${path}`;
}

export interface AssetRecord {
  documentId: string;
  filename: string;
  mime: string;
  size: number;
  url: string;
  alt: string;
  sourceMeta: AssetSourceMeta | null;
  createdAt: string;
  folderId: string | null;
}

function toRecord(row: typeof asset.$inferSelect): AssetRecord {
  return {
    documentId: row.documentId,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    url: absoluteAssetUrl(row.url),
    alt: row.alt,
    sourceMeta: row.sourceMeta ?? null,
    createdAt: row.createdAt.toISOString(),
    folderId: row.folderId ?? null,
  };
}

export async function insertAsset(
  db: Database,
  ctx: AccessContext,
  input: {
    documentId: string;
    filename: string;
    mime: string;
    size: number;
    relativePath: string;
    alt?: string;
    sourceMeta?: AssetSourceMeta;
  },
): Promise<AssetRecord> {
  requirePermission(ctx, "content.create");
  await db.insert(asset).values({
    documentId: input.documentId,
    filename: input.filename,
    mime: input.mime,
    size: input.size,
    url: input.relativePath,
    alt: input.alt ?? "",
    sourceMeta: input.sourceMeta ?? null,
    createdBy: ctx.userId,
    siteId: ctx.siteId,
  });
  return getAssetRecord(db, input.documentId);
}

export async function listAssets(db: Database, ctx: AccessContext): Promise<AssetRecord[]> {
  requirePermission(ctx, "content.read");
  const rows = await db
    .select()
    .from(asset)
    .where(eq(asset.siteId, ctx.siteId))
    .orderBy(desc(asset.createdAt), desc(asset.id));
  return rows.map(toRecord);
}

export async function findAssetBySource(
  db: Database,
  ctx: AccessContext,
  provider: string,
  providerId: string,
): Promise<AssetRecord | null> {
  const rows = await db
    .select()
    .from(asset)
    .where(
      and(
        eq(asset.siteId, ctx.siteId),
        sql`${asset.sourceMeta}->>'provider' = ${provider}`,
        sql`${asset.sourceMeta}->>'providerId' = ${providerId}`,
      ),
    )
    .orderBy(asc(asset.id))
    .limit(1);
  return rows[0] ? toRecord(rows[0]) : null;
}

async function getAssetRecord(db: Database, documentId: string): Promise<AssetRecord> {
  const rows = await db.select().from(asset).where(eq(asset.documentId, documentId)).limit(1);
  if (!rows[0]) throw Errors.notFound("Asset");
  return toRecord(rows[0]);
}

export async function getAssetRow(db: Database, documentId: string, siteId: string) {
  const rows = await db.select().from(asset).where(and(eq(asset.documentId, documentId), eq(asset.siteId, siteId))).limit(1);
  return rows[0] ?? null;
}

export async function updateAssetAlt(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  alt: string,
): Promise<AssetRecord> {
  requirePermission(ctx, "content.update");
  const res = await db.update(asset).set({ alt }).where(and(eq(asset.documentId, documentId), eq(asset.siteId, ctx.siteId))).returning();
  if (!res[0]) throw Errors.notFound("Asset");
  announceDeliveryChange(db, ctx.siteId, "asset", documentId);
  return toRecord(res[0]);
}

// Why: Media is served by file name with no database lookup, so deleting only the row leaves the image publicly downloadable.
function ignoreMissing(err: unknown): void {
  if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) throw err;
}

export async function removeAssetFiles(uploadsDir: string, relativePath: string): Promise<void> {
  // Why: A missing uploads folder must throw: ignoring it reported a successful erasure while the files stayed downloadable.
  try {
    await stat(uploadsDir);
  } catch {
    throw Errors.badRequest(
      `Cannot delete the asset's files: UPLOADS_DIR ('${uploadsDir}') does not exist, so the image would stay publicly downloadable. Point UPLOADS_DIR at the same directory the API serves /api/v1/media from (in Docker: the paperboy-uploads volume at /app/uploads).`,
    );
  }
  const fileName = relativePath.replace(`${MEDIA_PREFIX}/`, "");
  if (!fileName || fileName.includes("/") || fileName.includes("..")) return;
  await unlink(join(uploadsDir, fileName)).catch(ignoreMissing);
  const variantsDir = join(uploadsDir, "_variants");
  for (const v of await readdir(variantsDir).catch(() => [] as string[])) {
    if (v.startsWith(`${fileName}.`)) await unlink(join(variantsDir, v)).catch(ignoreMissing);
  }
}

export async function deleteAsset(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  uploadsDir?: string,
): Promise<{ relativePath: string }> {
  requirePermission(ctx, "content.delete");
  // Why: Files go inside the transaction: if they cannot be deleted the row comes back, so the erasure can be retried.
  const removed = await db.transaction(async (tx) => {
    const res = await tx.delete(asset).where(and(eq(asset.documentId, documentId), eq(asset.siteId, ctx.siteId))).returning({ url: asset.url });
    if (!res[0]) throw Errors.notFound("Asset");
    const relativePath = res[0].url;
    if (uploadsDir) await removeAssetFiles(uploadsDir, relativePath);
    return { relativePath };
  });
  announceDeliveryChange(db, ctx.siteId, "asset", documentId);
  return removed;
}
