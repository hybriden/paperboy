import { ChildSort } from "@paperboy/shared";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { nextCv } from "./cache-version.js";
import type { Database, Transaction } from "./client.js";
import { assertGlobalSingleton } from "./content-drafts.js";
import { assertSlugUnique, lockSiblingSlugs, siblingSlugs, workingSlug } from "./content-paths.js";
import { withUrlTracking } from "./content-publish.js";
import { getContentType } from "./content-type-store.js";
import { variantStatesBatch, workingVersionFirst } from "./content-variants.js";
import { Errors } from "./errors.js";
import { must } from "./narrow.js";
import { contentItem, contentReference, contentVersion } from "./schema.js";
import { type AccessContext, loadAuthorized, requirePermission } from "./scope.js";
import { announceDeliveryChange } from "./webhooks.js";

/* --------------------------------- move ----------------------------------- */

/**
 * Move a page within the hierarchy. `parentId === undefined` → reorder among the
 * current siblings (sortIndex only). Otherwise RE-PARENT to `parentId` (a page)
 * or to top level (`null`), with guards: destination scope, parent-must-be-page,
 * cycle prevention, per-locale sibling slug-uniqueness, and a sectionId cascade
 * over the moved subtree — all atomic. URLs recompute automatically; moving under
 * an unpublished parent is allowed (it simply isn't reachable by public path yet).
 */
export async function moveContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  opts: { parentId?: string | null; beforeId?: string | null; afterId?: string | null },
): Promise<void> {
  requirePermission(ctx, "content.update");
  const item = await loadAuthorized(db, ctx, documentId);

  const reparent = opts.parentId !== undefined && opts.parentId !== item.parentId;
  let targetParentId: string | null = item.parentId;
  let newSection: string = item.sectionId ?? item.documentId;

  if (reparent) {
    const newParentId = opts.parentId ?? null;
    if (newParentId === null) {
      // Top level → the page becomes its own section root.
      newSection = documentId;
      if (!ctx.siteWide && !ctx.sections.includes(documentId)) {
        throw Errors.forbidden("Cannot move content to a section outside your scope");
      }
    } else {
      if (newParentId === documentId) throw Errors.conflict("Cannot move a page under itself");
      const newParent = await loadAuthorized(db, ctx, newParentId); // scope-checks the destination
      if (newParent.kind !== "page") throw Errors.badRequest("Pages can only be nested under pages");
      // Acyclicity is re-checked INSIDE the write tx under a per-site lock (S2-M10),
      // so a concurrent opposing reparent can't interleave between check and write
      // and commit a cycle. (This pre-tx load only validates the destination/scope.)
      newSection = newParent.sectionId ?? newParent.documentId;
      if (!ctx.siteWide && !ctx.sections.includes(newSection)) {
        throw Errors.forbidden("Cannot move content into a section outside your scope");
      }
    }
    targetParentId = newParentId;
  }

  const move = () => db.transaction(async (tx) => {
    if (reparent) {
      // Serialize structural moves within the site so the acyclicity check and the
      // reparent write are atomic — two opposing concurrent reparents can't both
      // pass and form a cycle. The advisory xact lock auto-releases on commit/rollback.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`move:${ctx.siteId}`}))`);
      // Sibling URL-segment uniqueness at the destination, for every locale that
      // has a segment — under the same lock a save into that slot takes.
      const localeRows = await tx
        .select({ locale: contentVersion.locale })
        .from(contentVersion)
        .where(eq(contentVersion.documentId, documentId));
      for (const locale of new Set(localeRows.map((r) => r.locale))) {
        const slug = await workingSlug(tx, documentId, locale);
        if (!slug) continue;
        await lockSiblingSlugs(tx, item.siteId, targetParentId, locale);
        await assertSlugUnique(tx, documentId, targetParentId, locale, slug);
      }
      if (targetParentId !== null) {
        // Re-walk up from the destination against COMMITTED state under the lock.
        const guard = new Set<string>();
        let cur: string | null = targetParentId;
        while (cur && !guard.has(cur)) {
          guard.add(cur);
          if (cur === documentId) throw Errors.conflict("Cannot move a page under its own descendant");
          const rows: { parentId: string | null }[] = await tx
            .select({ parentId: contentItem.parentId })
            .from(contentItem)
            .where(eq(contentItem.documentId, cur))
            .limit(1);
          cur = rows[0]?.parentId ?? null;
        }
      }
      await tx
        .update(contentItem)
        .set({ parentId: targetParentId, sectionId: newSection })
        .where(eq(contentItem.documentId, documentId));
      // Cascade the new section to the whole moved subtree (guarded downward BFS).
      const visited = new Set<string>([documentId]);
      let frontier = [documentId];
      while (frontier.length) {
        const kids = await tx
          .select({ documentId: contentItem.documentId })
          .from(contentItem)
          .where(
            and(
              inArray(contentItem.parentId, frontier),
              // Children inherit their parent's site, so a cross-site child should
              // be impossible — belt-and-braces so a stray row can never have its
              // section rewritten from another tenant's move.
              eq(contentItem.siteId, item.siteId),
              // Trashed descendants too: they come back under this page on
              // restore, and must come back in the section it now belongs to.
            ),
          );
        const next = kids.map((k) => k.documentId).filter((id) => !visited.has(id));
        next.forEach((id) => visited.add(id));
        if (next.length) {
          await tx.update(contentItem).set({ sectionId: newSection }).where(inArray(contentItem.documentId, next));
        }
        frontier = next;
      }
    }

    // Order within the destination sibling group (now includes the moved node).
    const siblings = await tx
      .select({ documentId: contentItem.documentId })
      .from(contentItem)
      .where(
        and(
          targetParentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, targetParentId),
          // MUST be site-filtered: `isNull(parentId)` matches the roots of EVERY
          // site, so without this a reorder in one site renumbered every other
          // site's root order (and their nav + deliveryList ordering with it).
          eq(contentItem.siteId, item.siteId),
          isNull(contentItem.deletedAt),
        ),
      )
      .orderBy(asc(contentItem.sortIndex), asc(contentItem.id));
    const ids = siblings.map((s) => s.documentId).filter((id) => id !== documentId);
    let insertAt = ids.length;
    if (opts.beforeId && ids.includes(opts.beforeId)) insertAt = ids.indexOf(opts.beforeId);
    else if (opts.afterId && ids.includes(opts.afterId)) insertAt = ids.indexOf(opts.afterId) + 1;
    ids.splice(insertAt, 0, documentId);
    await tx.execute(sql`
      UPDATE content_item AS c SET sort_index = v.i
      FROM (VALUES ${sql.join(ids.map((id, i) => sql`(${id}::text, ${i * 10}::int)`), sql`, `)}) AS v(id, i)
      WHERE c.document_id = v.id`);
  });
  // Re-parenting moves the public URL of the page and its whole subtree.
  await (reparent ? withUrlTracking(db, item, move) : move());
  announceDeliveryChange(db, item.siteId, "moved", documentId);
}

/**
 * Declare how a container page orders its children: "manual" (the drag-and-drop
 * tree order), or a computed rule — "name" | "createdAt" | "data.<field>",
 * "-" prefix for descending. The admin tree AND delivery's default list order
 * both follow the rule, so editors and readers see the same sequence.
 */
export async function setChildSort(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  rule: string,
): Promise<void> {
  requirePermission(ctx, "content.update");
  const item = await loadAuthorized(db, ctx, documentId);
  if (item.kind !== "page") throw Errors.badRequest("Child ordering applies to pages (containers), not blocks or globals");
  const parsed = ChildSort.safeParse(rule);
  if (!parsed.success) {
    throw Errors.validation(parsed.error.issues[0]?.message ?? "Invalid childSort rule");
  }
  await db.update(contentItem).set({ childSort: parsed.data }).where(eq(contentItem.documentId, documentId));
  announceDeliveryChange(db, item.siteId, "sorted", documentId);
}

/* --------------------------------- trash ---------------------------------- */

/** Load an item INCLUDING soft-deleted, with the same scope check as loadAuthorized. */
async function loadAnyState(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<typeof contentItem.$inferSelect> {
  const rows = await db.select().from(contentItem).where(eq(contentItem.documentId, documentId)).limit(1);
  const item = rows[0];
  if (!item) throw Errors.notFound("Content");
  if (item.siteId !== ctx.siteId) throw Errors.notFound("Content"); // multisite: not in the active site
  if (!ctx.siteWide && !ctx.sections.includes(item.sectionId ?? item.documentId)) {
    throw Errors.forbidden("Out of scope for this content");
  }
  return item;
}

/**
 * Soft-delete to trash: marks the item AND its whole page subtree `deletedAt`
 * and unpublishes every locale (so trashed content vanishes from delivery
 * immediately — no-leak). Recoverable via restoreContent. Atomic.
 */
export async function softDelete(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<{ trashed: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAuthorized(db, ctx, documentId);

  const now = new Date();
  const result = await withUrlTracking(db, item, () => db.transaction(async (tx) => {
    // Collect the subtree (guarded downward BFS) in the same transaction that trashes it.
    const ids = [documentId];
    const visited = new Set<string>([documentId]);
    let frontier = [documentId];
    while (frontier.length) {
      const kids = await tx
        .select({ documentId: contentItem.documentId })
        .from(contentItem)
        .where(and(inArray(contentItem.parentId, frontier), isNull(contentItem.deletedAt)));
      const next = kids.map((k) => k.documentId).filter((id) => !visited.has(id));
      next.forEach((id) => { visited.add(id); ids.push(id); });
      frontier = next;
    }
    await tx.update(contentItem).set({ deletedAt: now }).where(inArray(contentItem.documentId, ids));
    // Bump cv on the way out, same reason as unpublishContent: delivery's ETag is
    // derived from the cv of the rows it returned, so trashing without bumping left
    // the ETag byte-identical and a CDN kept serving the trashed pages.
    const cv = await nextCv(tx);
    await tx
      .update(contentVersion)
      .set({ isCurrentPublished: false, cv })
      .where(and(inArray(contentVersion.documentId, ids), eq(contentVersion.isCurrentPublished, true)));
    return { trashed: ids.length };
  }));
  announceDeliveryChange(db, item.siteId, "trashed", documentId);
  return result;
}

/** Restore from trash (clears deletedAt). Republishing is a separate, explicit step. */
export async function restoreContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<{ restored: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAnyState(db, ctx, documentId);
  if (!item.deletedAt) throw Errors.conflict("Item is not in the trash");
  // Cannot restore into a still-trashed parent (would orphan the subtree).
  if (item.parentId) {
    const p = await db.select({ deletedAt: contentItem.deletedAt }).from(contentItem).where(eq(contentItem.documentId, item.parentId)).limit(1);
    if (p[0]?.deletedAt) throw Errors.conflict("Restore the parent page first");
  }
  await assertGlobalSingleton(db, await getContentType(db, item.type), item.siteId, item.documentId);

  // Restore the item + ONLY the descendants trashed in the SAME sweep. softDelete
  // stamps one shared `deletedAt` across a sweep and skips already-trashed nodes,
  // so a descendant with a different timestamp was trashed separately (earlier) and
  // must stay trashed (S2-M8) — restoring it would resurrect content the user never
  // asked back. Scope both the walk and the update to the parent's sweep timestamp.
  const ts = item.deletedAt;
  return db.transaction(async (tx) => {
    // The restored page comes back at its old URL segments; a live sibling may
    // have taken one meanwhile (trashed pages don't hold their slug). Check
    // under the same lock every slug writer takes.
    if (item.kind === "page") await assertRestoredSlugsFree(tx, item);
    const ids = [documentId];
    const visited = new Set<string>([documentId]);
    let frontier = [documentId];
    while (frontier.length) {
      const kids = await tx
        .select({ documentId: contentItem.documentId })
        .from(contentItem)
        .where(and(inArray(contentItem.parentId, frontier), eq(contentItem.deletedAt, ts)));
      const next = kids.map((k) => k.documentId).filter((id) => !visited.has(id));
      next.forEach((id) => { visited.add(id); ids.push(id); });
      frontier = next;
    }
    await tx.update(contentItem).set({ deletedAt: null }).where(and(inArray(contentItem.documentId, ids), eq(contentItem.deletedAt, ts)));
    return { restored: ids.length };
  });
}

/** Refuse a restore that would put two live sibling pages on one URL segment. */
async function assertRestoredSlugsFree(tx: Transaction, item: typeof contentItem.$inferSelect): Promise<void> {
  // Each locale's WORKING row (draft, else live, else latest), as siblingSlugs
  // reads the other pages. Trashing demotes the live row, so "draft or live"
  // found nothing for a page that was published with no pending draft.
  const own = await tx
    .selectDistinctOn([contentVersion.locale], { locale: contentVersion.locale, slug: contentVersion.slug })
    .from(contentVersion)
    .where(eq(contentVersion.documentId, item.documentId))
    .orderBy(contentVersion.locale, ...workingVersionFirst);
  for (const loc of new Set(own.map((r) => r.locale))) {
    await lockSiblingSlugs(tx, item.siteId, item.parentId, loc);
    const taken = await siblingSlugs(tx, item.documentId, item.parentId, loc, item.siteId);
    const clash = own.find((r) => r.locale === loc && r.slug && taken.has(r.slug));
    if (clash) {
      throw Errors.conflict(
        `Can't restore: another page here now uses the URL segment "${clash.slug}" (${loc}). ` +
          "Change that page's slug (or move it), then restore this one.",
      );
    }
  }
}

/** List trashed items in scope (each with its display name) — powers the Trash view. */
export async function listTrash(
  db: Database,
  ctx: AccessContext,
): Promise<{ documentId: string; type: string; kind: string; name: string; deletedAt: string }[]> {
  requirePermission(ctx, "content.read");
  const rows = await db
    .select()
    .from(contentItem)
    .where(and(sql`${contentItem.deletedAt} is not null`, eq(contentItem.siteId, ctx.siteId)))
    .orderBy(desc(contentItem.deletedAt));
  const visible = rows.filter((i) => ctx.readSiteWide || ctx.sections.includes(i.sectionId ?? i.documentId));
  const trashStates = await variantStatesBatch(db, visible.map((i) => i.documentId));
  const out: { documentId: string; type: string; kind: string; name: string; deletedAt: string }[] = [];
  for (const item of visible) {
    const states = trashStates.get(item.documentId) ?? {};
    out.push({
      documentId: item.documentId,
      type: item.type,
      kind: item.kind,
      name: Object.values(states)[0]?.name ?? item.documentId,
      deletedAt: must(item.deletedAt, "a trashed item's deletion date").toISOString(),
    });
  }
  return out;
}

/** Permanently delete every trashed item in scope (with its versions + outgoing references). */
export async function emptyTrash(
  db: Database,
  ctx: AccessContext,
): Promise<{ purged: number }> {
  requirePermission(ctx, "content.delete");
  const rows = await db
    .select({ documentId: contentItem.documentId, sectionId: contentItem.sectionId })
    .from(contentItem)
    .where(and(sql`${contentItem.deletedAt} is not null`, eq(contentItem.siteId, ctx.siteId)));
  const ids = rows
    .filter((i) => ctx.siteWide || ctx.sections.includes(i.sectionId ?? i.documentId))
    .map((i) => i.documentId);
  if (ids.length === 0) return { purged: 0 };
  await db.transaction(async (tx) => {
    await tx.delete(contentReference).where(inArray(contentReference.fromDocumentId, ids));
    await tx.delete(contentVersion).where(inArray(contentVersion.documentId, ids));
    await tx.delete(contentItem).where(inArray(contentItem.documentId, ids));
  });
  return { purged: ids.length };
}
