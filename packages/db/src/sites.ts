import { asc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { must } from "./narrow.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { removeSiteRoles } from "./site-roles.access.js";
import { DEFAULT_SITE_ID, asset, contentItem, contentReference, contentType, contentVersion, deliveryKey, folder, formSubmission, locale, mcpToken, site, userRole, userScope, webhook, webhookDelivery } from "./schema.js";

/**
 * The `site` entity (multisite). Content, delivery keys, media and user scopes
 * are partitioned by site; content types, locales and users are shared (D2).
 * Authorization threading (AccessContext.siteId, delivery key → site) is layered
 * on top of these query primitives in later phases.
 */

export type Site = typeof site.$inferSelect;

/** The fixed Default site that all pre-multisite data was backfilled into. */
export async function getDefaultSite(db: Database): Promise<Site> {
  const rows = await db.select().from(site).where(eq(site.id, DEFAULT_SITE_ID)).limit(1);
  if (!rows[0]) throw Errors.notFound("Default site"); // 0012 guarantees it exists
  return rows[0];
}

export async function getSiteById(db: Database, id: string): Promise<Site | null> {
  const rows = await db.select().from(site).where(eq(site.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function getSiteBySlug(db: Database, slug: string): Promise<Site | null> {
  const rows = await db.select().from(site).where(eq(site.slug, slug)).limit(1);
  return rows[0] ?? null;
}

/**
 * The sites a user can open, oldest first: "all" with any every-site role
 * (`user_role.site_id` NULL — what every role was before #130), otherwise the
 * sites they hold a one-site role in.
 */
export async function userSiteIds(db: Database, userId: string): Promise<string[] | "all"> {
  const rows = await db.select({ siteId: userRole.siteId }).from(userRole).where(eq(userRole.userId, userId));
  if (rows.some((r) => r.siteId === null)) return "all";
  const held = new Set(rows.map((r) => r.siteId));
  const sites = await db.select({ id: site.id }).from(site).orderBy(asc(site.createdAt), asc(site.slug));
  return sites.map((s) => s.id).filter((id) => held.has(id));
}

/** The sites this user can open, oldest first (the Default site sorts first by created_at). */
export async function listSites(db: Database, ctx: AccessContext): Promise<Site[]> {
  requirePermission(ctx, "content.read");
  const all = await db.select().from(site).orderBy(asc(site.createdAt), asc(site.slug));
  const ids = await userSiteIds(db, ctx.userId);
  return ids === "all" ? all : all.filter((s) => ids.includes(s.id));
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Create a new site. Cross-site administration, so it requires `user.manage`
 * (the closest existing super-admin permission; per-site RBAC lands in Phase 5).
 * `defaultLocale` must be an existing, enabled locale (locales are shared).
 */
export async function createSite(
  db: Database,
  ctx: AccessContext,
  input: { slug: string; name: string; defaultLocale: string },
): Promise<Site> {
  requirePermission(ctx, "user.manage");
  const slug = input.slug.trim().toLowerCase();
  const name = input.name.trim();
  if (!SLUG_RE.test(slug)) {
    throw Errors.badRequest("Site slug must be lowercase letters, numbers and single hyphens (e.g. 'brand-a')");
  }
  if (!name) throw Errors.badRequest("Site name is required");
  if (await getSiteBySlug(db, slug)) throw Errors.conflict(`A site with slug '${slug}' already exists`);

  const loc = await db.select().from(locale).where(eq(locale.code, input.defaultLocale)).limit(1);
  if (!loc[0]) throw Errors.badRequest(`Unknown default locale '${input.defaultLocale}'`);

  const id = `site_${nanoid(16)}`;
  await db.insert(site).values({ id, slug, name, defaultLocale: input.defaultLocale, active: true });
  return must(await getSiteById(db, id), `the site '${id}'`);
}

/**
 * Rename a site (display name and/or slug). Cross-site admin (user.manage).
 * Targets an explicit siteId so any site can be renamed from the Sites panel
 * without switching the active site. Slug stays unique + URL-safe.
 */
export async function renameSite(
  db: Database,
  ctx: AccessContext,
  siteId: string,
  input: { name?: string; slug?: string },
): Promise<Site> {
  requirePermission(ctx, "user.manage");
  const existing = await getSiteById(db, siteId);
  if (!existing) throw Errors.notFound("Site");

  const patch: Partial<typeof site.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw Errors.badRequest("Site name is required");
    patch.name = name;
  }
  if (input.slug !== undefined) {
    const slug = input.slug.trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw Errors.badRequest("Site slug must be lowercase letters, numbers and single hyphens (e.g. 'brand-a')");
    }
    const clash = await getSiteBySlug(db, slug);
    if (clash && clash.id !== siteId) throw Errors.conflict(`A site with slug '${slug}' already exists`);
    patch.slug = slug;
  }
  if (Object.keys(patch).length === 0) return existing; // nothing to change
  await db.update(site).set(patch).where(eq(site.id, siteId));
  return must(await getSiteById(db, siteId), `the site '${siteId}'`);
}

/**
 * Delete a site AND everything partitioned to it: content (incl. trash and all
 * versions/references), media assets, folders, delivery keys, user scopes,
 * webhooks (with their delivery log) and form submissions — the last two carry a
 * site FK too (migrations 0022/0023), and a site holding either could not be
 * deleted at all. Cross-site admin (user.manage). Irreversible, so the caller must echo the
 * site's slug in `confirmSlug` — a mismatch is rejected with the expected value
 * so a mistaken caller can self-correct. The Default site can never be deleted.
 */
export async function deleteSite(
  db: Database,
  ctx: AccessContext,
  siteId: string,
  confirmSlug: string | undefined,
): Promise<{ site: Site; contentItems: number; assets: number; assetPaths: string[]; deliveryKeys: number }> {
  requirePermission(ctx, "user.manage");
  const existing = await getSiteById(db, siteId);
  if (!existing) throw Errors.notFound("Site");
  if (siteId === DEFAULT_SITE_ID) {
    throw Errors.badRequest("The Default site cannot be deleted — it anchors single-site write paths");
  }
  if (confirmSlug !== existing.slug) {
    throw Errors.badRequest(
      `Deleting a site is irreversible and removes all of its content, media, delivery keys, webhooks and form submissions. ` +
        `Pass confirm='${existing.slug}' (the site's slug) to proceed.`,
    );
  }

  let assets = 0;
  let assetPaths: string[] = [];
  let keys = 0;
  let docIds: string[] = [];
  await db.transaction(async (tx) => {
    // Collected inside the transaction so a document created between the read
    // and the delete cannot be left behind referencing a site that is gone.
    docIds = (await tx.select({ documentId: contentItem.documentId }).from(contentItem).where(eq(contentItem.siteId, siteId))).map((d) => d.documentId);
    if (docIds.length > 0) {
      await tx.delete(contentReference).where(inArray(contentReference.fromDocumentId, docIds));
      await tx.delete(contentVersion).where(inArray(contentVersion.documentId, docIds));
      await tx.delete(contentItem).where(eq(contentItem.siteId, siteId));
    }
    // Return the PATHS, not just a count: the caller owns the filesystem and must
    // unlink them. Deleting only the rows left every image publicly downloadable
    // at its old URL forever (the media mount serves by filename, no DB lookup),
    // so a site delete could not satisfy a right-to-erasure request.
    // `url` IS the stored relative path (see deleteAsset, which returns it as
    // relativePath) — the column is named url, there is no relativePath column.
    const removed = await tx.delete(asset).where(eq(asset.siteId, siteId)).returning({ url: asset.url });
    assetPaths = removed.map((r) => r.url);
    assets = removed.length;
    await tx.delete(folder).where(eq(folder.siteId, siteId));
    keys = (await tx.delete(deliveryKey).where(eq(deliveryKey.siteId, siteId)).returning({ id: deliveryKey.id })).length;
    await tx.delete(userScope).where(eq(userScope.siteId, siteId));
    await removeSiteRoles(tx, ctx, siteId); // one-site roles only; every-site (NULL) roles stay
    await tx.delete(mcpToken).where(eq(mcpToken.siteId, siteId)); // tokens scoped to it; every-site (NULL) tokens stay
    await tx.delete(formSubmission).where(eq(formSubmission.siteId, siteId));
    await tx.delete(contentType).where(eq(contentType.siteId, siteId)); // its own types; its content is gone above
    const hooks = await tx.delete(webhook).where(eq(webhook.siteId, siteId)).returning({ id: webhook.id });
    if (hooks.length > 0) await tx.delete(webhookDelivery).where(inArray(webhookDelivery.webhookId, hooks.map((h) => h.id)));
    await tx.delete(site).where(eq(site.id, siteId));
  });
  return { site: existing, contentItems: docIds.length, assets, assetPaths, deliveryKeys: keys };
}
