import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AccessContext,
  type Database,
  audit,
  createDb,
  getAccessContext,
  getSiteById,
  getSiteBySlug,
  listSites,
  resolveRequestedLocale,
} from "@paperboy/db";
import type { Permission } from "@paperboy/shared";
import { DATABASE_URL } from "./config.js";

export const db: Database = createDb(DATABASE_URL).db;
/**
 * The AccessContext for the tool call in flight.
 *
 * Module-level so the ~40 tool handlers can read it without threading a
 * parameter, and AsyncLocalStorage-backed so two OVERLAPPING calls that name
 * different sites can never see each other's — a plain mutable `ctx` would let
 * a concurrent call write into the wrong site, which is the exact class of bug
 * multisite partitioning exists to prevent.
 */
export interface Scope {
  /** The AccessContext tools run under. */
  ctx: AccessContext;
  /** The site the PRESENTING token is confined to; null = every site. */
  tokenSiteId: string | null;
}
export const scope = new AsyncLocalStorage<Scope>();
/** The process's own scope: stdio's only one, and the seed for each HTTP request. */
let bootScope: Scope | undefined;
export function setBootScope(next: Scope): void {
  bootScope = next;
}
export function cur(): Scope {
  const current = scope.getStore() ?? bootScope;
  if (!current) throw new Error("No MCP session scope: the server has not finished booting");
  return current;
}
/**
 * The site the presenting TOKEN is confined to, or null for a cross-site token.
 * A credential-level cap: it bounds `PAPERBOY_SITE` and every per-call `site`,
 * so a narrow token cannot reach wider by asking. It lives in the per-request
 * scope, not a module variable, so one HTTP server can serve a site-scoped and
 * a cross-site token at once without either inheriting the other's reach.
 */
export const tokenSite = (): string | null => cur().tokenSiteId;
export interface BootIdentity {
  userId: string;
  /** The BOOT token's cap — what PAPERBOY_SITE is checked against at startup. */
  siteId: string | null;
}
export const ctx = (): AccessContext => cur().ctx;

/**
 * Resolve a tool call's `site` (slug or id) to the AccessContext to run it in.
 *
 * Deliberately NOT cached: HTTP mode re-resolves the identity per request so a
 * demotion applies live, and a cached per-site context would outlive it.
 */
export async function ctxForSite(site: string): Promise<AccessContext> {
  const found = (await getSiteById(db, site)) ?? (await getSiteBySlug(db, site));
  const cap = tokenSite();
  if (found && cap && found.id !== cap) {
    const mine = await getSiteById(db, cap);
    throw new Error(
      `This MCP token is scoped to the ${mine ? `'${mine.slug}'` : cap} site and cannot act in '${site}'. Mint a token for that site in Settings → Agent access, or one for every site.`,
    );
  }
  if (!found) {
    // Self-teaching (agent-API rule #2): name the sites that exist, so the agent
    // fixes this in one step instead of guessing slugs.
    const known = (await reachableSites()).map((x) => `${x.slug} (${x.id})`).join(", ");
    throw new Error(`Unknown site "${site}". This token can act in: ${known || "none"}. Call list_sites to see them.`);
  }
  return { ...(await getAccessContext(db, ctx().userId, found.id)), via: "mcp" };
}

/** The sites this token may act in — every site, or just the one it is scoped to. */
export async function reachableSites() {
  const all = await listSites(db, ctx());
  const cap = tokenSite();
  return cap ? all.filter((x) => x.id === cap) : all;
}

/**
 * Users and their (global) roles, content types, type templates and the audit
 * trail belong to EVERY site, so a token capped to one site must not touch
 * them — an Admin token scoped to site A could otherwise create an Admin and
 * sign in with access to every site, turning the cap into a suggestion.
 */
export function requireCrossSiteToken(what: string): void {
  if (tokenSite()) {
    throw new Error(
      `${what} is shared by every site, so a token scoped to one site cannot do this. ` +
        `Mint a token for every site in Settings → Agent access (scope: "Every site") and use that one.`,
    );
  }
}

/** Some data-layer reads don't self-check RBAC (the REST routes gate them); the
 *  MCP enforces the same verb here. */
export function need(perm: Permission): void {
  if (!ctx().permissions.includes(perm)) throw new Error(`Missing permission: ${perm}`);
}
export const persp = (preview?: boolean): "preview" | "published" => (preview ? "preview" : "published");

/**
 * Authorize a delivery_* read.
 *
 * On the HTTP API these reads are authorized by `verifyDeliveryKey` — a public key
 * gets published content, a preview key gets drafts. MCP has no delivery key, and
 * used to substitute NOTHING: every delivery tool called the chokepoint directly,
 * so any token (even a Viewer's, or a section-scoped Author's) could read every
 * unpublished draft in the site with `preview: true`.
 *
 * The delivery chokepoint is key-scoped, not section-scoped, so it cannot express
 * "only this Author's sections". Hence: content.read for any perspective, and the
 * PREVIEW perspective additionally requires site-wide read.
 */
export function needDelivery(preview?: boolean): void {
  if (preview && !ctx().readSiteWide) {
    throw new Error(
      "The preview perspective (unpublished drafts) requires site-wide read access, and your account is limited to specific sections. Use list_content / get_content instead — they enforce your section scope. Omit `preview` (or set it to false) to read published content through delivery_*.",
    );
  }
}

/** Omitted locale → the document's safe locale (default-locale variant, else
 *  its sole locale, else a self-teaching error) — never a silent fork of a
 *  phantom 'en' branch on a nb-only document (rule 5; 2026-06-07 incident). */
export const locFor = (documentId: string, locale?: string) => resolveRequestedLocale(db, documentId, locale, ctx());

/** Audit entry for an MCP write — the same trail as the API routes. Every tool
 *  AWAITS it so a failed insert lands in that tool's stderr trail (rule #6); it
 *  is logged rather than thrown because the write itself already succeeded. */
export function mcpAudit(action: string, documentId?: string | null, locale?: string | null, detail?: object): Promise<void> {
  return audit(db, { siteId: ctx().siteId, actorUserId: ctx().userId, action, documentId: documentId ?? null, locale: locale ?? null, ip: "mcp", detail }).catch((err: unknown) =>
    console.error(`[paperboy-mcp] audit failed for ${action}:`, err),
  );
}
