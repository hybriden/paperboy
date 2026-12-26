import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE, visitorCookieAction } from "./app/lib/ab";
import { adminOriginsFromEnv, buildContentSecurityPolicy, frameAncestorsFor } from "./app/lib/csp";

const DRAFT_COOKIE = "__prerender_bypass";

// Why: X-Frame-Options is left out on purpose: it cannot allow only the CMS, so it would block the preview.
export function proxy(req: NextRequest) {
  // Why: The cookie is set on the request too, so that this very render already sees it.
  const vid = visitorCookieAction(req.cookies);
  const newId = vid === "set" ? crypto.randomUUID() : null;
  if (newId) req.cookies.set(VISITOR_COOKIE, newId);
  const res = NextResponse.next(newId ? { request: { headers: req.headers } } : undefined);
  if (newId) {
    res.cookies.set(VISITOR_COOKIE, newId, {
      maxAge: VISITOR_COOKIE_MAX_AGE,
      sameSite: "lax",
      httpOnly: true,
      path: "/",
      secure: req.nextUrl.protocol === "https:" || req.headers.get("x-forwarded-proto") === "https",
    });
  } else if (vid === "delete") {
    res.cookies.delete(VISITOR_COOKIE);
  }
  const hostname = (req.headers.get("host") ?? "").split(":")[0] ?? "";
  const ancestors = frameAncestorsFor({
    secFetchDest: req.headers.get("sec-fetch-dest"),
    hasPreviewCredential:
      req.nextUrl.searchParams.has("pbt") ||
      req.nextUrl.searchParams.has("pb") ||
      req.cookies.has(DRAFT_COOKIE),
    hostname,
    adminOrigins: adminOriginsFromEnv(),
    isProduction: process.env.NODE_ENV === "production",
  });
  res.headers.set("Content-Security-Policy", buildContentSecurityPolicy(ancestors));
  // Why: Without Vary, a CDN would blank the preview or serve the relaxed framing policy to the public.
  res.headers.set("Vary", "Sec-Fetch-Dest");
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
