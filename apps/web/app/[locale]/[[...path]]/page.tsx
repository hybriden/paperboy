import type { Metadata } from "next";
import { cookies, draftMode } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import { PreviewBridge } from "../../components/PreviewBridge";
import { Renderer } from "../../components/Renderer";
import { experimentView, visitorKey } from "../../lib/ab";
import { fetchByPath, fetchList, fetchStart, reportExposures } from "../../lib/delivery";
import { adminOriginsFromEnv } from "../../lib/csp";
import { isPreviewRequest } from "../../lib/preview";

// Why: Dynamic rendering also makes the response uncacheable, so a shared cache never pins one A/B version.
export const dynamic = "force-dynamic";

// Why: Without a configured origin the absolute URLs are left out in production, because a guessed host would be wrong.
function publicOrigin(): string | null {
  const configured = process.env.SITE_ORIGIN?.replace(/\/+$/, "");
  if (configured) return configured;
  return process.env.NODE_ENV === "production" ? null : "http://localhost:8092";
}

const urlPathOf = (path: string[] | undefined): string => (path?.length ? `/${path.join("/")}` : "");

const resolve = cache(async (locale: string, urlPath: string, preview: boolean) =>
  urlPath ? fetchByPath(urlPath, locale, preview) : fetchStart(locale, preview),
);

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; path?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const { locale, path } = await params;
  const preview = await isPreviewRequest((await draftMode()).isEnabled, await searchParams);
  const content = await resolve(locale, urlPathOf(path), preview);
  if (!content) return { title: "Not found" };

  const seo = content.seo;
  if (!seo) return { title: content.name };

  const ogImages = seo.og.image ? [{ url: seo.og.image.url, alt: seo.og.image.alt }] : undefined;
  return {
    title: seo.title,
    description: seo.description ?? undefined,
    robots: seo.robots,
    alternates: seo.canonicalPath ? { canonical: seo.canonicalPath } : undefined,
    openGraph: {
      title: seo.og.title,
      description: seo.og.description ?? undefined,
      type: seo.og.type === "article" ? "article" : "website",
      siteName: seo.og.siteName ?? undefined,
      images: ogImages,
    },
    twitter: {
      card: seo.twitter.card === "summary_large_image" ? "summary_large_image" : "summary",
      title: seo.og.title,
      description: seo.og.description ?? undefined,
      images: ogImages,
    },
  };
}

function JsonLd({ seo, origin }: { seo: NonNullable<Awaited<ReturnType<typeof resolve>>>["seo"]; origin: string | null }) {
  if (!seo) return null;
  const abs = (p: string): string | undefined => {
    if (p.startsWith("http")) return p;
    return origin ? `${origin}${p.startsWith("/") ? "" : "/"}${p}` : undefined;
  };
  const id = seo.canonicalPath ? abs(seo.canonicalPath) : undefined;
  const graph: Record<string, unknown>[] = [{ ...seo.jsonLd, ...(id ? { "@id": id, url: id } : {}) }];
  const trail = seo.breadcrumb.filter((b) => b.urlPath);
  if (trail.length > 1) {
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: trail.map((b, i) => {
        const item = b.urlPath ? abs(b.urlPath) : undefined;
        return { "@type": "ListItem", position: i + 1, name: b.name, ...(item ? { item } : {}) };
      }),
    });
  }
  return (
    <script
      type="application/ld+json"
      // oxlint-disable-next-line react/no-danger -- JSON.stringify output with every "<" escaped, so no value can close the script element
      dangerouslySetInnerHTML={{
        __html: JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c"),
      }}
    />
  );
}

export default async function ContentPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; path?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, path } = await params;
  const urlPath = urlPathOf(path);
  const sp = await searchParams;
  const preview = await isPreviewRequest((await draftMode()).isEnabled, sp);
  const resolved = await resolve(locale, urlPath, preview);
  const jar = await cookies();
  const ab = resolved ? experimentView(resolved, { preview, pbab: sp.pbab, visitorKey: () => visitorKey(jar) }) : null;
  const content = ab?.item ?? null;
  if (ab?.exposures.length) after(() => reportExposures(ab.exposures));

  let posts: Awaited<ReturnType<typeof fetchList>> | undefined;
  if (content && content.type === "ListPage") {
    const cfg = content.data;
    const listedType = typeof cfg.listedType === "string" && cfg.listedType ? cfg.listedType : "BlogPost";
    const pageSize = typeof cfg.pageSize === "number" && cfg.pageSize > 0 ? cfg.pageSize : 20;
    posts = (await fetchList(listedType, locale, preview, content.documentId)).slice(0, pageSize);
  }

  if (!content) {
    // Why: A not-found page sent with HTTP 200 gets indexed as a real page.
    notFound();
  }

  return (
    <>
      <JsonLd seo={content.seo} origin={publicOrigin()} />
      {preview && (
        <div className="draft-ribbon">Preview — viewing the latest draft</div>
      )}
      <div className="langbar">
        Language: <strong>{content.locale}</strong> · URL <strong>/{locale}{urlPath || " (start page)"}</strong> · cv {content.cv}
      </div>
      <Renderer content={content} posts={posts} locale={locale} basePath={urlPath} preview={preview} experiments={ab?.exposures} />
      {preview && <PreviewBridge parentOrigins={adminOriginsFromEnv()} />}
    </>
  );
}
