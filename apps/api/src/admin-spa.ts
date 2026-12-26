import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";

// Why: Stock search thumbnails must be hotlinked under the Unsplash API terms, so img-src needs its CDNs; frame-src is open for the cross-origin preview.
export const ADMIN_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https://images.unsplash.com https://plus.unsplash.com; font-src 'self' data:; " +
  "connect-src 'self'; frame-src http: https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// Why: COOP is left off the OAuth consent page, because a web MCP client opens it in a popup and needs window.opener to finish connecting.
const ADMIN_COOP = "same-origin";
const withoutCoop = (path: string): boolean => path === "/oauth" || path.startsWith("/oauth/");

// Why: A cached index.html references hashed chunks that the next deploy deleted, and the admin then fails to load its modules.
const NO_CACHE = "no-cache, no-store, must-revalidate";
const IMMUTABLE = "public, max-age=31536000, immutable";
const ONE_DAY = "public, max-age=86400";

const API_PATHS = ["/api", "/health", "/.well-known", "/mcp"];

const pathOf = (url: string): string => url.replace(/\?[\s\S]*$/, "");

export function isAdminSpaPath(url: string): boolean {
  let path = pathOf(url);
  // Why: The router decodes paths, so an undecoded /%61pi/v1/auth/login would count as an admin page and escape every rate limit.
  try {
    path = decodeURI(path);
  } catch {
    return false;
  }
  return !API_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

export async function registerAdminSpa(app: FastifyInstance, distDir: string): Promise<void> {
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(
      `ADMIN_DIST_DIR="${distDir}" has no index.html. Point it at the built admin ` +
        "(`pnpm --filter @paperboy/admin build` writes apps/admin/dist), or unset it to serve the API only.",
    );
  }
  const indexHtml = readFileSync(indexPath, "utf8");
  const sendIndex = (reply: FastifyReply, path = "/") => {
    reply.code(200).type("text/html; charset=utf-8").header("Cache-Control", NO_CACHE).header("Content-Security-Policy", ADMIN_CSP);
    if (!withoutCoop(path)) reply.header("Cross-Origin-Opener-Policy", ADMIN_COOP);
    return reply.send(indexHtml);
  };

  app.get("/robots.txt", { schema: { hide: true } }, async (_req, reply) =>
    reply.type("text/plain; charset=utf-8").send("User-agent: *\nDisallow: /\n"),
  );

  app.get("/", { schema: { hide: true } }, async (_req, reply) => sendIndex(reply));

  await app.register(fastifyStatic, {
    root: distDir,
    prefix: "/",
    decorateReply: false,
    index: false,
    preCompressed: true,
    setHeaders: (res, filePath) => {
      const rel = relative(distDir, filePath).split(sep).join("/");
      if (/\.html(\.gz|\.br)?$/.test(rel)) {
        res.header("Cache-Control", NO_CACHE);
        res.header("Content-Security-Policy", ADMIN_CSP);
        res.header("Cross-Origin-Opener-Policy", ADMIN_COOP);
      } else {
        res.header("Cache-Control", rel.startsWith("assets/") ? IMMUTABLE : ONE_DAY);
      }
    },
  });

  app.setNotFoundHandler(async (req, reply) => {
    const path = pathOf(req.url);
    if ((req.method === "GET" || req.method === "HEAD") && isAdminSpaPath(path) && !path.startsWith("/assets/")) {
      return sendIndex(reply, path);
    }
    return reply.code(404).send({ message: `Route ${req.method}:${req.url} not found`, error: "Not Found", statusCode: 404 });
  });
}
