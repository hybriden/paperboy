import { coerceData, type ContentDetail } from "@paperboy/shared";
import { and, desc, eq, ne, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "./client.js";
import { assertGlobalSingleton, getContent, scheduleSurvivesEdit } from "./content-drafts.js";
import { localeCodes } from "./content-locales.js";
import { assertSlugUnique, withSiblingSlugLock } from "./content-paths.js";
import { rebuildReferences } from "./content-references.js";
import { loadTypeRegistry, requireType } from "./content-validation.js";
import { currentPublished, latestVersion, nextVersionNumber } from "./content-variants.js";
import { Errors } from "./errors.js";
import { contentItem, contentReference, contentVersion } from "./schema.js";
import { type AccessContext, loadAuthorized, requirePermission } from "./scope.js";
import { announceDeliveryChange } from "./webhooks.js";

// Why: Discarding a page's only version leaves a ghost row in the tree that cannot be opened, so that is refused.
export async function discardDraft(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<void> {
  requirePermission(ctx, "content.update");
  const item = await loadAuthorized(db, ctx, documentId);
  const others = await db
    .select({ id: contentVersion.id })
    .from(contentVersion)
    .where(
      and(
        eq(contentVersion.documentId, documentId),
        or(ne(contentVersion.locale, loc), ne(contentVersion.status, "draft")),
      ),
    )
    .limit(1);
  if (others.length === 0) {
    throw Errors.badRequest(
      "This page has never been published, so there is no version to fall back to — discarding its only draft would leave an empty page in the tree. Move the page to trash instead to remove it.",
    );
  }
  const reg = await loadTypeRegistry(db, item.siteId);
  const type = reg.known.get(item.type)?.def;
  await db.transaction(async (tx) => {
    await tx
      .delete(contentVersion)
      .where(
        and(
          eq(contentVersion.documentId, documentId),
          eq(contentVersion.locale, loc),
          eq(contentVersion.status, "draft"),
        ),
      );
    // Why: References must follow the version now shown, or "Used on" misses blocks the draft had removed and calls them safe to delete.
    if (!type) return;
    const remaining = (await currentPublished(tx, documentId, loc)) ?? (await latestVersion(tx, documentId, loc));
    await rebuildReferences(tx, documentId, loc, type, remaining?.data ?? {}, reg.blockTypes);
  });
}

export async function deleteVariant(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<{ ok: true; deleted: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAuthorized(db, ctx, documentId);
  const rows = await db
    .select({ locale: contentVersion.locale })
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId));
  const locales = new Set(rows.map((r) => r.locale));
  if (!locales.has(loc)) throw Errors.badRequest(`No '${loc}' version exists to delete.`);
  if (locales.size <= 1) {
    throw Errors.badRequest(
      `Cannot delete the only language version ('${loc}') of this content — move the whole page to trash instead.`,
    );
  }
  const deleted = await db.transaction(async (tx) => {
    await tx
      .delete(contentReference)
      .where(and(eq(contentReference.fromDocumentId, documentId), eq(contentReference.fromLocale, loc)));
    return tx
      .delete(contentVersion)
      .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
      .returning({ id: contentVersion.id });
  });
  announceDeliveryChange(db, item.siteId, "variant-deleted", documentId);
  return { ok: true, deleted: deleted.length };
}

export async function listVersions(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
) {
  requirePermission(ctx, "content.read");
  await loadAuthorized(db, ctx, documentId, "read");
  return db
    .select({
      id: contentVersion.id,
      versionNumber: contentVersion.versionNumber,
      status: contentVersion.status,
      isCurrentPublished: contentVersion.isCurrentPublished,
      name: contentVersion.name,
      createdAt: contentVersion.createdAt,
      createdBy: contentVersion.createdBy,
      createdVia: contentVersion.createdVia,
      needsReview: contentVersion.needsReview,
      publishAt: contentVersion.publishAt,
      expireAt: contentVersion.expireAt,
    })
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));
}

export async function markReviewed(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.update");
  await loadAuthorized(db, ctx, documentId);
  // Why: An agent that publishes directly leaves no draft, so approval must also clear the flag on the live row.
  await db
    .update(contentVersion)
    .set({ needsReview: false })
    .where(
      and(
        eq(contentVersion.documentId, documentId),
        eq(contentVersion.locale, loc),
        or(eq(contentVersion.status, "draft"), eq(contentVersion.isCurrentPublished, true)),
      ),
    );
  return getContent(db, ctx, documentId, loc);
}

export async function getVersion(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  versionId: number,
) {
  requirePermission(ctx, "content.read");
  await loadAuthorized(db, ctx, documentId, "read");
  const rows = await db
    .select()
    .from(contentVersion)
    .where(
      and(
        eq(contentVersion.id, versionId),
        eq(contentVersion.documentId, documentId),
        eq(contentVersion.locale, loc),
      ),
    )
    .limit(1);
  const v = rows[0];
  if (!v) throw Errors.notFound("Version");
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    status: v.status,
    isCurrentPublished: v.isCurrentPublished,
    name: v.name,
    slug: v.slug,
    displayInNav: v.displayInNav,
    data: v.data,
    createdAt: v.createdAt.toISOString(),
    createdBy: v.createdBy,
  };
}

export async function restoreVersion(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  versionId: number,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.update");
  const item = await loadAuthorized(db, ctx, documentId);
  const reg = await loadTypeRegistry(db, ctx.siteId);
  const type = requireType(reg, item.type);

  const srcRows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.id, versionId), eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .limit(1);
  const src = srcRows[0];
  if (!src) throw Errors.notFound("Version");

  // Why: An old version may hold richtext from before the sanitizer, and one bad node blanks the whole document in the editor.
  const data = coerceData(type, src.data, loc, reg.blockTypes, await localeCodes(db));

  await withSiblingSlugLock(db, item, loc, async (tx) => {
    if (item.kind === "page" && src.slug) {
      await assertSlugUnique(tx, documentId, item.parentId, loc, src.slug);
    }
    const existingDraft = await tx
      .select()
      .from(contentVersion)
      .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc), eq(contentVersion.status, "draft")))
      .limit(1);
    if (existingDraft[0]) {
      await tx
        .update(contentVersion)
        // Why: Without a new revision, an editor holding the old token saves straight over the restore with no conflict.
        .set({
          name: src.name,
          slug: src.slug,
          displayInNav: src.displayInNav,
          data,
          revision: sql`${contentVersion.revision} + 1`,
          createdBy: ctx.userId,
          createdAt: new Date(),
          comment: `Restored from v${src.versionNumber}`,
          createdVia: ctx.via ?? null,
          needsReview: ctx.via === "mcp" || ctx.via === "agent",
          ...(scheduleSurvivesEdit(ctx) ? {} : { publishAt: null }),
        })
        .where(eq(contentVersion.id, existingDraft[0].id));
    } else {
      await tx.insert(contentVersion).values({
        documentId,
        locale: loc,
        status: "draft",
        isCurrentPublished: false,
        versionNumber: await nextVersionNumber(tx, documentId, loc),
        name: src.name,
        slug: src.slug,
        displayInNav: src.displayInNav,
        data,
        createdBy: ctx.userId,
        createdVia: ctx.via ?? null,
        needsReview: ctx.via === "mcp" || ctx.via === "agent",
        comment: `Restored from v${src.versionNumber}`,
      });
    }
    await rebuildReferences(tx, documentId, loc, type, data, reg.blockTypes);
  });
  return getContent(db, ctx, documentId, loc);
}

export async function cloneContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.create");
  const src = await loadAuthorized(db, ctx, documentId);
  const reg = await loadTypeRegistry(db, ctx.siteId);
  const type = requireType(reg, src.type);
  await assertGlobalSingleton(db, type, src.siteId);

  const newId = nanoid(24);
  const section = src.sectionId ?? src.documentId;
  const newSection = src.parentId ? section : newId;
  if (!ctx.siteWide && !ctx.sections.includes(newSection)) {
    throw Errors.forbidden("Cannot duplicate content outside your sections");
  }

  const allRows = await db
    .select()
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId))
    .orderBy(desc(contentVersion.versionNumber));
  const byLocale = new Map<string, typeof contentVersion.$inferSelect>();
  for (const r of allRows) {
    const cur = byLocale.get(r.locale);
    if (!cur || (r.status === "draft" && cur.status !== "draft") || (r.isCurrentPublished && cur.status !== "draft" && !cur.isCurrentPublished)) {
      byLocale.set(r.locale, r);
    }
  }

  const locales = await localeCodes(db);
  await db.transaction(async (tx) => {
    await tx.insert(contentItem).values({
      documentId: newId,
      type: src.type,
      kind: src.kind,
      parentId: src.parentId,
      sortIndex: (src.sortIndex ?? 0) + 1,
      sectionId: newSection,
      // Why: Without siteId the column default puts the copy in the Default site, which is another site's tree.
      siteId: src.siteId,
      folderId: src.folderId,
      createdBy: ctx.userId,
    });
    for (const [code, row] of byLocale) {
      const data = coerceData(type, row.data, code, reg.blockTypes, locales);
      await tx.insert(contentVersion).values({
        documentId: newId,
        locale: code,
        status: "draft",
        isCurrentPublished: false,
        versionNumber: 1,
        name: `${row.name} (copy)`,
        slug: src.kind === "page" ? null : row.slug,
        displayInNav: row.displayInNav,
        data,
        createdBy: ctx.userId,
        createdVia: ctx.via ?? null,
        needsReview: row.needsReview || ctx.via === "mcp" || ctx.via === "agent",
      });
      await rebuildReferences(tx, newId, code, type, data, reg.blockTypes);
    }
    if (byLocale.size === 0) {
      await tx.insert(contentVersion).values({
        documentId: newId,
        locale: loc,
        status: "draft",
        isCurrentPublished: false,
        versionNumber: 1,
        name: "Untitled (copy)",
        slug: null,
        displayInNav: true,
        data: {},
        createdBy: ctx.userId,
      });
    }
  });
  return getContent(db, ctx, newId, loc);
}
