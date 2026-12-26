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

/**
 * Throw away the draft and fall back to the published version.
 *
 * Refuses when the draft is the document's LAST version anywhere — a page that
 * was created but never published has nothing to fall back to, so discarding
 * would delete the only version and leave the `content_item` row behind with
 * none. That ghost still sits in the page tree (named after its own documentId,
 * since there is no version to read a name from) and opens a broken editor.
 * Live 2026-07-27: three MCP-created BlogPosts under /blog were tidied up this
 * way and became un-editable rows in the tree. `deleteVariant` refuses the same
 * move for the same reason — trash removes a whole document, discard does not.
 */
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
        // Anything the document would still own after the delete below.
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
    // The reference index follows the WORKING version, and that is now the live
    // one (or the latest). Left as the draft had it, "Used on" missed every
    // block the draft had removed and called it safe to delete.
    if (!type) return; // an uninstalled type has no fields to read references from
    const remaining = (await currentPublished(tx, documentId, loc)) ?? (await latestVersion(tx, documentId, loc));
    await rebuildReferences(tx, documentId, loc, type, remaining?.data ?? {}, reg.blockTypes);
  });
}

/**
 * Delete ONE language variant of a document: every version of that doc in that
 * locale (draft + published + history) plus its outgoing references. The locale
 * becomes untranslated again (getContent → versionNumber 0), so the editor's
 * "Translate from …" offer reappears — the way to re-translate a variant that
 * was filled wrong. Distinct from discardDraft (keeps the published version) and
 * trash (removes the WHOLE document). Refuses to delete the document's ONLY
 * remaining locale — that would orphan the item; trash it instead.
 */
export async function deleteVariant(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<{ ok: true; deleted: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAuthorized(db, ctx, documentId); // not-found / cross-site guard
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
  // References are keyed (fromDocumentId, fromLocale); both deletes land together.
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

/* -------------------------------- versions -------------------------------- */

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

/**
 * Human approval of an agent-written draft: clears the review flag (and
 * records who approved in created_via staying intact — the audit log carries
 * the approver). Requires content.update; the editor exposes it as "Approve".
 */
export async function markReviewed(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.update");
  await loadAuthorized(db, ctx, documentId);
  // Clear the flag on the WORKING version: the draft when one exists, but ALSO
  // the current published row — an agent that publishes directly leaves no
  // draft behind, and a draft-only update made Approve a silent no-op on such
  // documents (2026-06-07: the editor badge sat on the published version and
  // the button "did nothing" — 200 OK, zero rows touched).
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

/**
 * Full payload of one historical version (for the compare/diff view). Scope-checked
 * like every read; the version must belong to (documentId, loc).
 */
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

/**
 * Restore a historical version's payload as the working draft (like
 * "republish a previous version" — but as a draft the editor can review before
 * publishing). The named version must belong to (documentId, loc). Reuses the
 * single-draft invariant: updates the existing draft, else seeds a new one.
 */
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

  // Coerce on restore too: a historic version may predate the richtext
  // sanitizer and still contain editor-breaking TipTap (one such node blanks
  // the whole doc in the admin), so it must not re-enter the working draft raw.
  const data = coerceData(type, src.data, loc, reg.blockTypes, await localeCodes(db));

  await withSiblingSlugLock(db, item, loc, async (tx) => {
    // Slug must stay unique among page siblings (the source slug may now collide).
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
        // revision: this is an in-place draft write like any other. Without the bump
        // an editor holding the pre-restore token saved straight over the restore —
        // 200, no conflict, and no history trace of what was lost.
        .set({
          name: src.name,
          slug: src.slug,
          displayInNav: src.displayInNav,
          data,
          revision: sql`${contentVersion.revision} + 1`,
          createdBy: ctx.userId,
          createdAt: new Date(),
          comment: `Restored from v${src.versionNumber}`,
          // A restore is a draft write like updateContent's: same provenance,
          // review flag and schedule rules.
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

/* --------------------------------- clone ---------------------------------- */

/**
 * Duplicate a content item as a sibling. Copies the working version of EVERY
 * locale (draft, else published, else latest) into fresh drafts on a new
 * document. Page slugs are cleared (forces re-entry → URL uniqueness). The new
 * document inherits type/kind/parent/section and lands at the end of its group.
 */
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
  // New top-level page becomes its own section; otherwise inherits source's.
  const newSection = src.parentId ? section : newId;
  if (!ctx.siteWide && !ctx.sections.includes(newSection)) {
    throw Errors.forbidden("Cannot duplicate content outside your sections");
  }

  // Snapshot each locale's working version.
  const allRows = await db
    .select()
    .from(contentVersion)
    .where(eq(contentVersion.documentId, documentId))
    .orderBy(desc(contentVersion.versionNumber));
  const byLocale = new Map<string, typeof contentVersion.$inferSelect>();
  for (const r of allRows) {
    const cur = byLocale.get(r.locale);
    // Prefer draft, then current published, then latest (first seen = highest version).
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
      // Inherit the SOURCE's site and folder. Omitting siteId let the column
      // DEFAULT ('site_default') apply, so duplicating inside any other site wrote
      // the copy into the Default site — and the getContent below then 404'd on the
      // active-site check, leaving an orphan copy in another tenant's tree.
      siteId: src.siteId,
      folderId: src.folderId,
      createdBy: ctx.userId,
    });
    for (const [code, row] of byLocale) {
      // Coerce on clone for the same reason as restoreVersion: the source data
      // may predate the richtext sanitizer.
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
        // A copy of unreviewed agent text is still unreviewed agent text.
        createdVia: ctx.via ?? null,
        needsReview: row.needsReview || ctx.via === "mcp" || ctx.via === "agent",
      });
      await rebuildReferences(tx, newId, code, type, data, reg.blockTypes);
    }
    // If the source had no version at all, seed an empty draft so the doc is editable.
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
