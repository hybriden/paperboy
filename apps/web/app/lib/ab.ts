import { applyExperiments, type DeliveryContent, type ExperimentExposure } from "@paperboycms/client";

// Why: Norwegian law (ekomloven §3-15) requires consent for a cookie that remembers the version, and serving robots differently is cloaking.

export const VISITOR_COOKIE = "pb_vid";
export const VISITOR_COOKIE_MAX_AGE = 60 * 60 * 24 * 395;

type Env = Record<string, string | undefined>;
type CookieReader = { get(name: string): { value: string } | undefined };

export function mayRememberVisitor(cookies: CookieReader, env: Env = process.env): boolean {
  if (env.PAPERBOY_AB_MODE !== "consent") return false;
  const consent = cookies.get(env.PAPERBOY_AB_CONSENT_COOKIE || "pb_consent")?.value;
  return consent === "1" || consent === "true";
}

export function visitorKey(cookies: CookieReader, env: Env = process.env): string {
  const remembered = mayRememberVisitor(cookies, env) ? cookies.get(VISITOR_COOKIE)?.value : undefined;
  return remembered || crypto.randomUUID();
}

export function visitorCookieAction(cookies: CookieReader, env: Env = process.env): "set" | "delete" | null {
  const has = cookies.get(VISITOR_COOKIE) !== undefined;
  if (mayRememberVisitor(cookies, env)) return has ? null : "set";
  return has ? "delete" : null;
}

export function experimentView<T extends DeliveryContent>(
  content: T,
  opts: { preview: boolean; pbab?: string | string[]; visitorKey: () => string },
): { item: T; exposures: ExperimentExposure[] } {
  if (!content.experiments?.length) return { item: content, exposures: [] };
  if (opts.preview) {
    const force = typeof opts.pbab === "string" ? opts.pbab : null;
    return { item: applyExperiments(content, { force }).item, exposures: [] };
  }
  return applyExperiments(content, { visitorKey: opts.visitorKey() });
}
