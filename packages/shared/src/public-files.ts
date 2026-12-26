import { z } from "zod";
import { type SiteUrlScheme, sitePath } from "./redirects.js";
import { trimTrailingSlashes } from "./url.js";

export const SeoFilesConfig = z.object({
  robotsExtra: z.string().max(4000).optional(),
  llmsSummary: z.string().max(2000).optional(),
  llmsOverride: z.string().max(20000).optional(),
  securityContact: z.string().max(300).optional(),
  securityPolicyUrl: z.string().max(300).optional(),
  securityLanguages: z.string().max(100).optional(),
  indexNowKey: z.string().regex(/^[a-zA-Z0-9-]{8,128}$/).optional(),
});
export type SeoFilesConfig = z.infer<typeof SeoFilesConfig>;

export function parseSeoFilesConfig(raw: unknown): SeoFilesConfig {
  const parsed = SeoFilesConfig.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export interface PublicPageEntry {
  documentId: string;
  type: string;
  name: string;
  locale: string;
  urlPath: string;
  lastmod: string;
  noIndex: boolean;
  description?: string;
}

const stripTrailingSlash = (u: string) => trimTrailingSlashes(u.trim());
const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function publicPageUrl(canonicalBaseUrl: string, locale: string, urlPath: string, scheme?: SiteUrlScheme): string {
  const path = sitePath(urlPath, locale, scheme ?? { localePrefix: "always", defaultLocale: "" });
  return `${stripTrailingSlash(canonicalBaseUrl)}${path === "/" ? "" : path}`;
}

export function buildRobotsTxt(opts: { canonicalBaseUrl?: string | null; robotsExtra?: string }): string {
  const lines = ["User-agent: *", "Allow: /"];
  const extra = opts.robotsExtra?.trim();
  if (extra) lines.push("", extra);
  if (opts.canonicalBaseUrl) lines.push("", `Sitemap: ${stripTrailingSlash(opts.canonicalBaseUrl)}/sitemap.xml`);
  return `${lines.join("\n")}\n`;
}

export function buildSitemapXml(pages: PublicPageEntry[], canonicalBaseUrl: string, scheme?: SiteUrlScheme): string {
  const indexable = pages.filter((p) => !p.noIndex);
  const byDoc = new Map<string, PublicPageEntry[]>();
  const entries = indexable.map((p) => {
    const siblings = byDoc.get(p.documentId) ?? [];
    siblings.push(p);
    byDoc.set(p.documentId, siblings);
    return { p, siblings };
  });
  const urls: string[] = [];
  for (const { p, siblings } of entries) {
    const loc = xmlEscape(publicPageUrl(canonicalBaseUrl, p.locale, p.urlPath, scheme));
    const alternates =
      siblings.length > 1
        ? siblings
            .map(
              (s) =>
                `    <xhtml:link rel="alternate" hreflang="${xmlEscape(s.locale)}" href="${xmlEscape(publicPageUrl(canonicalBaseUrl, s.locale, s.urlPath, scheme))}"/>`,
            )
            .join("\n")
        : "";
    urls.push(
      [
        "  <url>",
        `    <loc>${loc}</loc>`,
        `    <lastmod>${xmlEscape(p.lastmod)}</lastmod>`,
        alternates,
        "  </url>",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function buildLlmsTxt(opts: {
  siteName: string;
  canonicalBaseUrl: string;
  defaultLocale: string;
  pages: PublicPageEntry[];
  summary?: string;
  override?: string;
  scheme?: SiteUrlScheme;
}): string {
  const override = opts.override?.trim();
  if (override) return `${override}\n`;
  const lines = [`# ${opts.siteName}`];
  const summary = opts.summary?.trim();
  if (summary) lines.push("", `> ${summary.replace(/\s+/g, " ")}`);
  const pages = opts.pages.filter((p) => !p.noIndex && p.locale === opts.defaultLocale);
  if (pages.length) {
    lines.push("", "## Pages", "");
    for (const p of pages) {
      const url = publicPageUrl(opts.canonicalBaseUrl, p.locale, p.urlPath, opts.scheme);
      const desc = p.description?.trim();
      lines.push(`- [${p.name}](${url})${desc ? `: ${desc}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function normalizeContact(contact: string): string {
  const c = contact.trim();
  const isBareEmail = !/^[a-z][a-z0-9+.-]*:/i.test(c) && c.includes("@");
  return isBareEmail ? `mailto:${c}` : c;
}

export const SECURITY_TXT_VALIDITY_DAYS = 180;

export function buildSecurityTxt(
  opts: { securityContact?: string; securityPolicyUrl?: string; securityLanguages?: string; canonicalBaseUrl?: string | null },
  now: Date = new Date(),
): string | null {
  const contact = opts.securityContact?.trim();
  if (!contact) return null;
  const expires = new Date(now.getTime() + SECURITY_TXT_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const lines = [`Contact: ${normalizeContact(contact)}`, `Expires: ${expires.toISOString()}`];
  if (opts.securityPolicyUrl?.trim()) lines.push(`Policy: ${opts.securityPolicyUrl.trim()}`);
  if (opts.securityLanguages?.trim()) lines.push(`Preferred-Languages: ${opts.securityLanguages.trim()}`);
  if (opts.canonicalBaseUrl) lines.push(`Canonical: ${stripTrailingSlash(opts.canonicalBaseUrl)}/.well-known/security.txt`);
  return `${lines.join("\n")}\n`;
}
