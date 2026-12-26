import { type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

// Why: A rewrite would bake the API address in at build time; this reads it per request.
const API = process.env.PAPERBOY_API_URL ?? "http://localhost:8091";

const plain = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain" } });

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const safe = path.filter((p) => p && !p.includes("..") && !p.includes("/"));
  const upstream = new URL(`${API}/api/v1/media/${safe.map(encodeURIComponent).join("/")}`);
  upstream.search = req.nextUrl.search;
  let res: Response;
  try {
    res = await fetch(upstream.href);
  } catch {
    return plain("Media upstream unreachable", 502);
  }
  if (!res.ok) return plain(res.status === 404 ? "Not found" : `Media upstream error ${res.status}`, res.status);
  const headers = new Headers({
    "cache-control": res.headers.get("cache-control") ?? "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  });
  for (const name of ["content-type", "etag"]) {
    const value = res.headers.get(name);
    if (value) headers.set(name, value);
  }
  // Why: fetch returns a decoded body, so the upstream content-length is wrong whenever the response was content-encoded.
  const length = res.headers.get("content-length");
  if (length && !res.headers.get("content-encoding")) headers.set("content-length", length);
  return new Response(res.body, { status: 200, headers });
}
