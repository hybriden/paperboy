const API = process.env.PAPERBOY_API_URL ?? "http://localhost:8091";
const PUBLIC_KEY = process.env.PAPERBOY_PUBLIC_KEY ?? "pk_live_seed_public_key_value";

export async function publicFileResponse(file: "robots.txt" | "sitemap.xml" | "llms.txt" | "security.txt" | "indexnow.txt"): Promise<Response> {
  const res = await fetch(`${API}/api/v1/delivery/${file}`, {
    headers: { authorization: `Bearer ${PUBLIC_KEY}` },
    // Why: A cached fetch makes next build call the API, which isn't running in CI or Docker builds, and the build fails.
    cache: "no-store",
  });
  if (!res.ok) {
    return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return new Response(await res.text(), {
    status: 200,
    headers: {
      "content-type": res.headers.get("content-type") ?? "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
