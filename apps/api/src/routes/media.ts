import { createReadStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { nanoid } from "nanoid";
import sharp from "sharp";
import { z } from "zod";
import { uploadPath } from "../upload-path.js";

// Decompression-bomb / resource-DoS hardening (M8): cap the decoded pixel count
// (24 Mpix ≈ 6000×4000 — covers real photos, rejects bombs) and the libvips
// thread pool so a burst of transform requests can't pin every core. An
// over-limit source throws in sharp and falls back to serving the original below.
export const MAX_INPUT_PIXELS = 24_000_000;
sharp.concurrency(2);

/**
 * Media serving with on-the-fly image transforms:
 *
 *   GET /api/v1/media/<file>?w=800&format=webp&q=75
 *
 * Variants are generated once with sharp and cached on disk under
 * `<uploads>/_variants/`, then served like any static file. Width and quality
 * SNAP to fixed steps so the variant space is bounded (no disk-fill via
 * ?w=1..2000). Requests without transform params (and non-transformable types:
 * gif — animation — and pdf) stream the original.
 *
 * This `:file` param route wins over @fastify/static's wildcard for
 * single-segment paths, so it is the primary media server; the param regex
 * (no slashes, no dots beyond the extension) makes traversal impossible.
 */

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
};

// Bounded variant space: widths/qualities snap UP to the nearest step.
const WIDTHS = [64, 128, 256, 320, 480, 640, 768, 1024, 1280, 1600, 2000];
const QUALITIES = [50, 60, 75, 85, 90];
type ImageFormat = "webp" | "avif" | "jpeg" | "png";
const TRANSFORMABLE = new Map<string, ImageFormat>([["png", "png"], ["jpg", "jpeg"], ["jpeg", "jpeg"], ["webp", "webp"]]);

interface Variant {
  width: number | null;
  quality: number;
  format: ImageFormat;
}

// oxlint-disable-next-line node-security/no-arbitrary-file-access -- every caller passes an uploadPath() result, which is verified to stay inside the uploads folder
const statFile = (path: string) => stat(path).catch(() => null);
const mimeOf = (ext: string): string => MIME[ext] ?? "application/octet-stream";

function snapUp(value: number, allowed: number[]): number {
  return allowed.find((a) => a >= value) ?? Math.max(...allowed);
}

async function renderVariant(originalPath: string, { width, quality, format }: Variant): Promise<Buffer | null> {
  let img = sharp(originalPath, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS });
  if (width) img = img.resize({ width, withoutEnlargement: true });
  if (format === "webp") img = img.webp({ quality });
  else if (format === "avif") img = img.avif({ quality });
  else if (format === "jpeg") img = img.flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true });
  else img = img.png();
  return img.toBuffer().catch(() => null);
}

async function storeVariant(variantPath: string, buf: Buffer): Promise<void> {
  await mkdir(dirname(variantPath), { recursive: true });
  // Write-then-rename: concurrent requests never see a half-written variant.
  const tmp = `${variantPath}.${nanoid(6)}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, variantPath).catch(() => undefined); // lost race = another request already wrote it
}

function serveFile(reply: FastifyReply, path: string, mime: string, size: number): FastifyReply {
  reply.header("Content-Type", mime);
  reply.header("Content-Length", String(size));
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Cache-Control", "public, max-age=31536000, immutable");
  // Active-content formats (PDF can carry JS) must download, never render inline
  // on a trusted same-origin — nosniff doesn't stop a genuine application/pdf.
  if (mime === "application/pdf") reply.header("Content-Disposition", "attachment");
  return reply.send(createReadStream(path));
}

export async function registerMediaRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api/v1/media/:file",
    {
      // Transforms are CPU work — tighter than the static path, looser than writes.
      config: { rateLimit: { max: 300, timeWindow: "1 minute" } },
      schema: {
        tags: ["delivery"],
        params: z.object({
          // Server-generated names only: nanoid + single extension. No dots/slashes elsewhere.
          file: z.string().regex(/^[A-Za-z0-9_-]+\.(png|jpe?g|gif|webp|avif|pdf)$/i),
        }),
        querystring: z.object({
          /** Target width in px (snaps up to a fixed step; never enlarges). */
          w: z.coerce.number().int().min(1).max(4000).optional(),
          format: z.enum(["webp", "avif", "jpeg", "png"]).optional(),
          /** Quality 1–100 (snaps to a fixed step). */
          q: z.coerce.number().int().min(1).max(100).optional(),
        }),
      },
    },
    async (req, reply) => {
      const { file } = req.params;
      const { w, format, q } = req.query;
      const ext = extname(file).slice(1).toLowerCase();
      const originalPath = uploadPath(app.uploadsDir, file);
      const original = await statFile(originalPath);
      if (!original?.isFile()) return reply.code(404).send({ error: "not_found", message: "No such file" });
      const sendOriginal = () => serveFile(reply, originalPath, mimeOf(ext), original.size);

      const ownFormat = TRANSFORMABLE.get(ext);
      if (!ownFormat || (w == null && format == null && q == null)) return sendOriginal();

      const variant: Variant = {
        width: w != null ? snapUp(Math.max(16, w), WIDTHS) : null,
        quality: snapUp(q ?? 75, QUALITIES),
        format: format ?? ownFormat,
      };
      const variantExt = variant.format === "jpeg" ? "jpg" : variant.format;
      const variantPath = uploadPath(app.uploadsDir, "_variants", `${file}.w${variant.width ?? "orig"}q${variant.quality}.${variantExt}`);

      let rendered = await statFile(variantPath);
      if (!rendered) {
        const buf = await renderVariant(originalPath, variant);
        // Undecodable source (e.g. a corrupt upload): fall back to the original bytes.
        if (!buf) return sendOriginal();
        await storeVariant(variantPath, buf);
        rendered = await statFile(variantPath);
      }
      if (!rendered) throw new Error(`Image variant ${variantPath} is missing after it was written`);
      return serveFile(reply, variantPath, mimeOf(variantExt), rendered.size);
    },
  );
}
