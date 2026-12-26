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
// Why: With a plain module variable, overlapping calls that name different sites could write into the wrong one.
export interface Scope {
  ctx: AccessContext;
  tokenSiteId: string | null;
}
export const scope = new AsyncLocalStorage<Scope>();
let bootScope: Scope | undefined;
export function setBootScope(next: Scope): void {
  bootScope = next;
}
export function cur(): Scope {
  const current = scope.getStore() ?? bootScope;
  if (!current) throw new Error("No MCP session scope: the server has not finished booting");
  return current;
}
export const tokenSite = (): string | null => cur().tokenSiteId;
export interface BootIdentity {
  userId: string;
  siteId: string | null;
}
export const ctx = (): AccessContext => cur().ctx;

// Why: This is not cached, because a cached context would outlive a demotion.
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
    const known = (await reachableSites()).map((x) => `${x.slug} (${x.id})`).join(", ");
    throw new Error(`Unknown site "${site}". This token can act in: ${known || "none"}. Call list_sites to see them.`);
  }
  return { ...(await getAccessContext(db, ctx().userId, found.id)), via: "mcp" };
}

export async function reachableSites() {
  const all = await listSites(db, ctx());
  const cap = tokenSite();
  return cap ? all.filter((x) => x.id === cap) : all;
}

// Why: An Admin token limited to one site could otherwise create an Admin with access to every site.
export function requireCrossSiteToken(what: string): void {
  if (tokenSite()) {
    throw new Error(
      `${what} is shared by every site, so a token scoped to one site cannot do this. ` +
        `Mint a token for every site in Settings → Agent access (scope: "Every site") and use that one.`,
    );
  }
}

export function need(perm: Permission): void {
  if (!ctx().permissions.includes(perm)) throw new Error(`Missing permission: ${perm}`);
}
export const persp = (preview?: boolean): "preview" | "published" => (preview ? "preview" : "published");

// Why: The delivery layer cannot express section scopes, so a preview read would show a section-scoped user every draft in the site.
export function needDelivery(preview?: boolean): void {
  if (preview && !ctx().readSiteWide) {
    throw new Error(
      "The preview perspective (unpublished drafts) requires site-wide read access, and your account is limited to specific sections. Use list_content / get_content instead — they enforce your section scope. Omit `preview` (or set it to false) to read published content through delivery_*.",
    );
  }
}

export const locFor = (documentId: string, locale?: string) => resolveRequestedLocale(db, documentId, locale, ctx());

export function mcpAudit(action: string, documentId?: string | null, locale?: string | null, detail?: object): Promise<void> {
  return audit(db, { siteId: ctx().siteId, actorUserId: ctx().userId, action, documentId: documentId ?? null, locale: locale ?? null, ip: "mcp", detail }).catch((err: unknown) =>
    console.error(`[paperboy-mcp] audit failed for ${action}:`, err),
  );
}
