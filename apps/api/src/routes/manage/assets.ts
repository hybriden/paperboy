import {
  AppError,
  audit,
  createFolder,
  deleteAsset,
  deleteFolder,
  listAssets,
  listFolders,
  renameFolder,
  saveToUploadsDir,
  setAssetFolder,
  storeUploadedAsset,
  updateAssetAlt,
} from "@paperboy/db";
import {
  Asset,
  CreateFolderRequest,
  Folder,
  FolderKind,
  SetFolderRequest,
  UpdateFolderRequest,
} from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";
import { DocParams } from "./params.js";

export function registerAssetRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------- media -------------------------------- */
  app.get(
    "/assets",
    { schema: { tags: ["manage"], response: { 200: z.array(Asset) } } },
    async (req) => listAssets(app.db, accessCtxOf(req)),
  );

  app.post(
    "/assets",
    {
      preHandler: [requireCsrf, requirePermission("content.create")],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: { tags: ["manage"], response: { 200: Asset } },
    },
    async (req) => {
      const data = await req.file();
      if (!data) throw new AppError(400, "bad_request", "No file uploaded");
      let buf: Buffer;
      try {
        buf = await data.toBuffer();
      } catch {
        throw new AppError(413, "too_large", "Max file size is 5 MB");
      }
      if (data.file.truncated) throw new AppError(413, "too_large", "Max file size is 5 MB");
      const rec = await storeUploadedAsset(app.db, accessCtxOf(req), { buf, filename: data.filename }, saveToUploadsDir(app.uploadsDir));
      const documentId = rec.documentId;
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "asset.upload", documentId, ip: req.ip, detail: { mime: rec.mime, size: rec.size } });
      return rec;
    },
  );

  app.put(
    "/assets/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: z.object({ alt: z.string().max(300) }), response: { 200: Asset } } },
    async (req) => updateAssetAlt(app.db, accessCtxOf(req), req.params.documentId, req.body.alt),
  );

  app.delete(
    "/assets/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], params: DocParams, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      // uploadsDir passed → deleteAsset unlinks the bytes itself, so the API and
      // MCP surfaces erase identically.
      await deleteAsset(app.db, accessCtxOf(req), req.params.documentId, app.uploadsDir);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "asset.delete", documentId: req.params.documentId, ip: req.ip });
      return { ok: true };
    },
  );

  // Move an asset into a media folder (null = root/unfiled).
  app.put(
    "/assets/:documentId/folder",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: SetFolderRequest, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await setAssetFolder(app.db, accessCtxOf(req), req.params.documentId, req.body.folderId);
      return { ok: true };
    },
  );

  /* ----------------------------- asset-pane folders --------------------- */
  // Nested, per-site folders organizing the Media ('media') and Shared-blocks
  // ('block') libraries — two separate trees discriminated by `kind`.
  app.get(
    "/folders",
    { schema: { tags: ["manage"], querystring: z.object({ kind: FolderKind }), response: { 200: z.array(Folder) } } },
    async (req) => listFolders(app.db, accessCtxOf(req), req.query.kind),
  );

  app.post(
    "/folders",
    { preHandler: [requireCsrf, requirePermission("content.create")], schema: { tags: ["manage"], body: CreateFolderRequest, response: { 200: Folder } } },
    async (req) => {
      const f = await createFolder(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "folder.create", documentId: f.documentId, ip: req.ip, detail: { kind: f.kind } });
      return f;
    },
  );

  app.put(
    "/folders/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: UpdateFolderRequest, response: { 200: Folder } } },
    async (req) => {
      const f = await renameFolder(app.db, accessCtxOf(req), req.params.documentId, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "folder.update", documentId: req.params.documentId, ip: req.ip });
      return f;
    },
  );

  app.delete(
    "/folders/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], params: DocParams, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await deleteFolder(app.db, accessCtxOf(req), req.params.documentId);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "folder.delete", documentId: req.params.documentId, ip: req.ip });
      return { ok: true };
    },
  );
}
