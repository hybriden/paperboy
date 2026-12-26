import { draftMode } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { fetchByPath, fetchBySlug } from "../../lib/delivery";
import { DEFAULT_LOCALE } from "../../lib/locale";
import { matchesPreviewSecret, safeRedirectLocation } from "../../lib/preview";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(req.url);
  const secret = searchParams.get("secret");
  const locale = searchParams.get("locale") ?? DEFAULT_LOCALE;
  const path = searchParams.get("path");
  const slug = searchParams.get("slug");

  if (!matchesPreviewSecret(secret)) {
    return new NextResponse("Invalid preview secret", { status: 401 });
  }

  let redirectTo: string | null = null;
  if (path) {
    const clean = `/${path.split("/").filter(Boolean).join("/")}`;
    const content = await fetchByPath(clean, locale, true);
    if (content) redirectTo = `/${locale}${clean}`;
  } else {
    const content = await fetchBySlug(slug ?? "home", locale, true);
    if (content) redirectTo = `/${locale}/${content.slug ?? slug ?? "home"}`;
  }
  if (!redirectTo) return new NextResponse("No such content", { status: 404 });

  (await draftMode()).enable();
  // Why: A relative Location avoids trusting the Host header, which can be spoofed into an open redirect.
  return new NextResponse(null, { status: 307, headers: { Location: safeRedirectLocation(redirectTo) } });
}
