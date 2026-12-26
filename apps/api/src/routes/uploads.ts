import { type AssetRecord, Errors, audit, resolveUploadLink, saveToUploadsDir, storeUploadedAsset } from "@paperboy/db";
import type { FastifyInstance } from "fastify";
import { errorField, errorMessage } from "../errors.js";

// Why: The upload token is the only credential, and reading the session here would open the route to CSRF.

const MAX_FILES = 20;

export async function registerUploadRoutes(app: FastifyInstance, opts: { uploadsDir: string }): Promise<void> {
  const save = saveToUploadsDir(opts.uploadsDir);

  app.post(
    "/api/v1/uploads",
    {
      schema: { tags: ["uploads"], summary: "Upload files with an upload-link token (MCP create_upload_link); multipart/form-data, up to 20 files" },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
      const ctx = token ? await resolveUploadLink(app.db, token) : null;
      if (!ctx) {
        return reply.code(401).send({
          error: "unauthorized",
          message: "Missing, unknown or expired upload link — ask the Paperboy MCP for a new one (create_upload_link) and send it as 'Authorization: Bearer <token>'.",
        });
      }
      if (!ctx.permissions.includes("content.create")) throw Errors.forbidden("This upload link's user may no longer upload files");
      if (!req.isMultipart()) {
        return reply.code(400).send({ error: "bad_request", message: "Send multipart/form-data with one or more file fields, e.g. curl -F file=@photo.jpg" });
      }

      const assets: AssetRecord[] = [];
      const rejected: Array<{ filename: string; error: string }> = [];
      for await (const part of req.files({ limits: { files: MAX_FILES } })) {
        const filename = part.filename ?? "";
        try {
          const buf = await part.toBuffer();
          const rec = await storeUploadedAsset(app.db, ctx, { buf, filename }, save);
          await audit(app.db, {
            siteId: ctx.siteId,
            actorUserId: ctx.userId,
            action: "asset.upload",
            documentId: rec.documentId,
            ip: req.ip,
            detail: { mime: rec.mime, size: rec.size, via: "upload-link" },
          });
          assets.push(rec);
        } catch (err) {
          const tooBig = errorField(err, "code") === "FST_REQ_FILE_TOO_LARGE";
          rejected.push({ filename, error: tooBig ? "Max file size is 5 MB" : errorMessage(err) });
        }
      }
      if (!assets.length && !rejected.length) {
        return reply.code(400).send({ error: "bad_request", message: "No file uploaded — send one or more file fields, e.g. curl -F file=@photo.jpg" });
      }
      return reply.code(rejected.length ? 422 : 200).send({ assets, rejected });
    },
  );
}
