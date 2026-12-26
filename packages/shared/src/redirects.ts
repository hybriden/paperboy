import { trimTrailingSlashes } from "./url.js";
import { z } from "zod";

// Why: The published client has its own copy of the matcher, and the two must stay identical.

export const REDIRECT_STATUSES = [301, 302, 307, 308, 410] as const;
export type RedirectStatus = (typeof REDIRECT_STATUSES)[number];
export const RedirectOrigin = z.enum(["manual", "auto", "import"]);
export type RedirectOrigin = z.infer<typeof RedirectOrigin>;

export const LocalePrefix = z.enum(["always", "except-default"]);
export type LocalePrefix = z.infer<typeof LocalePrefix>;

export interface SiteUrlScheme {
  localePrefix: LocalePrefix;
  defaultLocale: string;
}

export function sitePath(urlPath: string, locale: string, scheme: SiteUrlScheme): string {
  const path = urlPath === "/" ? "" : urlPath;
  if (scheme.localePrefix === "except-default" && locale === scheme.defaultLocale) return path || "/";
  return `/${locale}${path}`;
}

export function normalizePath(raw: string): string {
  let path = raw.split(/[?#]/)[0] ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    // Why: A malformed escape is matched as written.
  }
  path = `/${path}`.replace(/\/{2,}/g, "/").toLowerCase();
  return path.length > 1 ? trimTrailingSlashes(path) : path;
}

export function parseRedirectSource(raw: string): { path: string; match: "exact" | "prefix" } | { error: string } {
  let input = raw.trim();
  if (!input) return { error: 'Source is required — a path like "/old-page" or a prefix like "/blog/*".' };
  if (/^https?:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      if (url.search) return { error: `Source "${raw}" has a query string. Sources match the path only — drop "${url.search}" (Keep query on the rule passes it along).` };
      input = url.pathname;
    } catch {
      return { error: `Source "${raw}" is not a valid URL.` };
    }
  }
  if (!input.startsWith("/")) return { error: `Source "${raw}" must start with "/", e.g. "/${input}".` };
  if (/[?#]/.test(input)) return { error: `Source "${raw}" has a query string or fragment. Sources match the path only — drop everything from "?" or "#".` };
  let match: "exact" | "prefix" = "exact";
  if (input.endsWith("/*")) {
    match = "prefix";
    input = input.slice(0, -2) || "/";
  }
  if (input.includes("*")) return { error: `Source "${raw}" uses "*" in the middle. Only a trailing "/*" (everything under a path) is supported.` };
  const path = normalizePath(input);
  if (match === "prefix" && path === "/") return { error: 'A prefix rule on "/*" would redirect the whole site. Name a section, e.g. "/blog/*".' };
  return { path, match };
}

export function formatRedirectSource(path: string, match: "exact" | "prefix"): string {
  return match === "prefix" ? `${path === "/" ? "" : path}/*` : path;
}

export function parseRedirectTarget(raw: string): { path: string } | { url: string } | { error: string } {
  const input = raw.trim();
  if (!input) return { error: "Target is required (or use status 410 Gone for a page that is gone for good)." };
  if (/^https?:\/\//i.test(input)) {
    try {
      return { url: new URL(input).toString() };
    } catch {
      return { error: `Target "${raw}" is not a valid URL.` };
    }
  }
  if (!input.startsWith("/")) return { error: `Target "${raw}" must be a path starting with "/" or a full https:// URL.` };
  if (input.startsWith("//")) return { error: `Target "${raw}" starts with "//", which browsers read as another site. Use a full https:// URL for an external target.` };
  return { path: input };
}

export interface RedirectManifestRule {
  id: number;
  from: string;
  match: "exact" | "prefix";
  to: string | null;
  status: RedirectStatus;
  keepQuery: boolean;
}

export interface RedirectManifest {
  version: 1;
  rules: RedirectManifestRule[];
}

export interface RedirectMatch {
  rule: RedirectManifestRule;
  status: RedirectStatus;
  location: string | null;
}

interface RuleHit {
  rule: RedirectManifestRule;
  suffix: string;
}

function findRule(rules: RedirectManifestRule[], path: string): RuleHit | null {
  const exact = rules.find((rule) => rule.match === "exact" && rule.from === path);
  if (exact) return { rule: exact, suffix: "" };
  let hit: RuleHit | null = null;
  for (const rule of rules) {
    if (rule.match !== "prefix") continue;
    const base = rule.from === "/" ? "" : rule.from;
    const matches = path === rule.from || path.startsWith(`${base}/`);
    if (matches && (!hit || rule.from.length > hit.rule.from.length)) hit = { rule, suffix: path.slice(base.length) };
  }
  return hit;
}

export function matchRedirect(manifest: RedirectManifest, requestPath: string): RedirectMatch | null {
  const [rawPath = "", ...q] = requestPath.split("?");
  const query = q.join("?").split("#")[0] ?? "";
  const path = normalizePath(rawPath);
  const hit = findRule(manifest.rules, path);
  if (!hit) return null;
  const { rule, suffix } = hit;
  if (rule.to === null) return { rule, status: rule.status, location: null };
  let location = suffix && suffix !== "/" ? `${trimTrailingSlashes(rule.to)}${suffix}` : rule.to;
  // Why: The suffix is visitor input, and browsers resolve "/\evil.example" to another host, which is an open redirect.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(location)) location = `/${location.replace(/^[/\\\s]+/, "")}`;
  if (rule.keepQuery && query) location += `${location.includes("?") ? "&" : "?"}${query}`;
  return { rule, status: rule.status, location };
}

export function isNoise404(path: string): boolean {
  return (
    path.length > 400 ||
    /\.php[~.]/i.test(path) ||
    /\.(php\d?|aspx?|axd|jsp|do|action|cgi|env|ini|sql|bak|old|orig|save|swp|log|git|json|ya?ml|toml|xml|config|properties|conf|cfg|pem|key|crt|tfstate|tfvars|hcl|map|db|sqlite\d?|gz|tgz|zip|tar|rar|7z|py|rb|sh|md|js|mjs|css)$/i.test(path) ||
    /\/\.(?!well-known\/security\.txt$)/i.test(path) ||
    /(^|\/)(wp-admin|wp-login|wp-includes|wp-json|wp-config|xmlrpc|wlwmanifest)/i.test(path) ||
    /\/wp-content(?!\/uploads\/\d{4}\/)/i.test(path) ||
    /(^|\/)(actuator|phpinfo|server-status|server-info|_profiler|web-inf|meta-inf|_vti_bin|_layouts|autodiscover|proc\/self|cgi-bin|phpmyadmin|vendor\/|admin\.php)/i.test(path) ||
    /^\/(_next|_nuxt|@vite|_app\/immutable|~)(\/|$)/i.test(path) ||
    /^\/:\d+$/.test(path) ||
    /^\/(tel|mailto|javascript|data):/i.test(path) ||
    /[[\]{}*$]/.test(path)
  );
}

export const REDIRECT_CSV_COLUMNS = ["source", "target", "status", "keepQuery", "note"] as const;

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// Why: A spreadsheet would run a cell that starts with =, +, - or @ as a formula.
export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const cell = (v: string | number | boolean | null | undefined) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
