import {
  createUploadLink,
  deleteAsset,
  importAssetFromUrl,
  importStockImage,
  listAssets,
  saveToUploadsDir,
  searchStockImages,
  storeUploadedAsset,
  updateAssetAlt,
} from "@paperboy/db";
import { z } from "zod";
import { PUBLIC_URL, UNSPLASH_ACCESS_KEY, UPLOADS_DIR } from "../config.js";
import { ctx, db, mcpAudit } from "../session.js";
import { tool } from "../registry.js";

/** base64 → bytes, accepting a data: URL prefix and line breaks; refuses anything else. */
function decodeBase64(data: string): Buffer {
  const body = data.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(body)) {
    throw new Error("dataBase64 is not valid base64. Send the file's bytes base64-encoded, optionally as a data: URL (data:image/jpeg;base64,/9j/4AAQ…).");
  }
  return Buffer.from(body, "base64");
}

function storeFile({ url, dataBase64, filename, alt }: { url?: string; dataBase64?: string; filename?: string; alt?: string }) {
  const save = saveToUploadsDir(UPLOADS_DIR);
  if (url) return importAssetFromUrl(db, ctx(), { url, filename, alt }, save);
  if (!dataBase64) throw new Error("Pass a url or dataBase64");
  return storeUploadedAsset(db, ctx(), { buf: decodeBase64(dataBase64), filename, alt }, save);
}

export function registerMediaTools(): void {
  /* -------------------------------- media -------------------------------- */
  tool(
    "list_assets", "content.read",
    "List this site's whole media library (images and PDFs), newest first, in one call (no paging, so a big library is a big response): each asset's documentId, filename, mime, size, public url, alt text, attribution for stock imports, and folder. Media is per site: pass `site` to see another site's library. An empty library gives []. Use it to reuse an existing image: an image field stores the asset's documentId, set with set_field. To add a new file use upload_asset (URL, base64 or stock photo) or create_upload_link (files on your machine).",
    {},
    () => listAssets(db, ctx()));
  tool(
    "update_asset_alt", "content.update",
    "Set (overwrite) an image asset's alt text — the description screen readers announce and search engines index. Alt text belongs to the ASSET, not to a page: every page showing the image picks up the change, and set_field/update_content cannot set it. documentId is the asset's (from list_assets or an upload), not a page's; an unknown one is refused as not found. Describe what the image shows in one sentence; use \"\" only for a purely decorative image. Returns the updated asset with its new alt. assist_writing cannot write alt text (it needs the image itself), so look at the image and write it.",
    { documentId: z.string().describe("The asset's documentId from list_assets or an upload result."), alt: z.string().describe("The new alt text, e.g. 'Two hikers on a ridge above a fjord at sunset'.") },
    async ({ documentId, alt }) => { const r = await updateAssetAlt(db, ctx(), documentId, alt); await mcpAudit("asset.alt", documentId); return r; });
  tool(
    "delete_asset", "content.delete",
    "Permanently delete a media asset — by the asset's documentId from list_assets, not a page's — removing the database row and the stored file. Irreversible. Content that still points at it is not blocked: delivery resolves those fields to null, so the image silently disappears from those pages — clear or replace them first. To stop using an image on one page, just clear that field with set_field and keep the asset. Returns {ok:true}.",
    { documentId: z.string().describe("The asset's documentId from list_assets.") },
    async ({ documentId }) => { await deleteAsset(db, ctx(), documentId, UPLOADS_DIR); await mcpAudit("asset.delete", documentId); return { ok: true }; });
  tool(
    "search_stock_images", "content.read",
    "Search the configured stock photo provider (Settings → Stock images; Unsplash) for photos to use on a page. Returns up to 24 candidates, best match first, each with id, description and attribution; nothing is stored yet. To USE one: upload_asset {stockImageId: <its id>} imports it into the media library, then set_field the returned asset documentId on an image field. Refused with a hint when no provider key is configured. To reuse a photo you already have, list_assets.",
    { query: z.string().min(1).max(200).describe("What the photo should show, e.g. 'mountain lake sunrise'") },
    ({ query }) => searchStockImages(db, ctx(), query, UNSPLASH_ACCESS_KEY),
  );
  tool(
    "create_upload_link", "content.create",
    "Get a 15-minute link for uploading LOCAL files (images, PDFs) into the media library — the way to upload files on your own machine, which this server can't read. POST them as multipart/form-data with the returned header, e.g. with curl (several -F file=@… per request is fine). The response lists each stored asset's documentId: set it on an image field with set_field, and give it alt text with update_asset_alt. The link uploads as you, into this site (pass `site` to upload into another), and expires after 15 minutes. Returns {uploadUrl, headers, expiresAt, example, limits}: PNG, JPEG, GIF, WEBP or PDF, max 5 MB per file, up to 20 files per request. Refused when the server has no PUBLIC_URL configured — then use upload_asset with dataBase64. For a file at a public URL, or a stock photo, use upload_asset instead.",
    {},
    async () => {
      if (!PUBLIC_URL) throw new Error("Upload links need PUBLIC_URL (the CMS's public origin, e.g. https://cms.example.com) set on the MCP server. Use upload_asset with a url or dataBase64 instead.");
      const link = await createUploadLink(db, ctx());
      await mcpAudit("upload_link.create", null, null, { expiresAt: link.expiresAt.toISOString() });
      const uploadUrl = `${PUBLIC_URL}/api/v1/uploads`;
      return {
        uploadUrl,
        headers: { Authorization: `Bearer ${link.token}` },
        expiresAt: link.expiresAt.toISOString(),
        example: `curl -H "Authorization: Bearer ${link.token}" -F file=@photo-1.jpg -F file=@photo-2.jpg ${uploadUrl}`,
        limits: "PNG, JPEG, GIF, WEBP or PDF; max 5 MB per file; up to 20 files per request",
      };
    },
  );
  tool(
    "upload_asset", "content.create",
    "Add a file (PNG, JPEG, GIF, WEBP or PDF, max 5 MB) to the media library from exactly one source: a public URL, base64 bytes, or a stock photo id from search_stock_images (stored with its attribution). Returns the new asset — set its documentId on an image field with set_field. Each call stores a NEW asset, even for a file already in the library (reuse one via list_assets). A URL must be publicly reachable: private-network addresses are refused at every redirect hop, and a download over 5 MB is cut off with an error. For files on YOUR machine prefer create_upload_link: base64 through a tool call costs roughly 1 token per 2-3 bytes.",
    {
      url: z.url().optional().describe("Public http(s) URL of the file itself (not a web page showing it)"),
      dataBase64: z.string().optional().describe("The file's bytes, base64-encoded (a data: URL prefix is accepted)"),
      stockImageId: z.string().min(1).max(200).optional().describe("A photo id from search_stock_images; the image is downloaded from the stock provider."),
      filename: z.string().max(255).optional().describe("Display name in the media library, e.g. 'hero.jpg' (url and base64 only; a stock photo is named by the provider)"),
      alt: z.string().max(300).optional().describe("Alt text (for a stock photo, defaults to the provider's description)"),
    },
    async ({ url, dataBase64, stockImageId, filename, alt }) => {
      if ([url, dataBase64, stockImageId].filter(Boolean).length !== 1) {
        throw new Error("Pass exactly one of url, dataBase64 or stockImageId. Example: {\"url\": \"https://example.com/photo.jpg\", \"alt\": \"A calculator on a desk\"}");
      }
      if (stockImageId) {
        if (filename) throw new Error("filename can't be set for a stock photo (the provider names it): send stockImageId without filename.");
        const rec = await importStockImage(db, ctx(), { providerId: stockImageId, alt }, { envKey: UNSPLASH_ACCESS_KEY, save: saveToUploadsDir(UPLOADS_DIR) });
        await mcpAudit("asset.import", rec.documentId, null, { provider: rec.sourceMeta?.provider, providerId: stockImageId, mime: rec.mime, size: rec.size });
        return rec;
      }
      const rec = await storeFile({ url, dataBase64, filename, alt });
      await mcpAudit("asset.upload", rec.documentId, null, { mime: rec.mime, size: rec.size, via: url ? "url" : "base64" });
      return rec;
    },
  );
}
