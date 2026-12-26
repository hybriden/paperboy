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
      newSection = documentId;
      if (!ctx.siteWide && !ctx.sections.includes(documentId)) {
        throw Errors.forbidden("Cannot move content to a section outside your scope");
      }
    } else {
      if (newParentId === documentId) throw Errors.conflict("Cannot move a page under itself");
      const newParent = await loadAuthorized(db, ctx, newParentId);
      if (newParent.kind !== "page") throw Errors.badRequest("Pages can only be nested under pages");
      newSection = newParent.sectionId ?? newParent.documentId;
      if (!ctx.siteWide && !ctx.sections.includes(newSection)) {
        throw Errors.forbidden("Cannot move content into a section outside your scope");
      }
    }
    targetParentId = newParentId;
  }

  const move = () => db.transaction(async (tx) => {
    if (reparent) {
      // Why: The cycle check and the write share this lock, or two opposing moves at once could both pass and form a cycle.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`move:${ctx.siteId}`}))`);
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
      const visited = new Set<string>([documentId]);
      let frontier = [documentId];
      while (frontier.length) {
        const kids = await tx
          .select({ documentId: contentItem.documentId })
          .from(contentItem)
          .where(
            and(
              inArray(contentItem.parentId, frontier),
              eq(contentItem.siteId, item.siteId),
              // Why: Trashed descendants are included: they come back under this page and must then belong to its section.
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

    const siblings = await tx
      .select({ documentId: contentItem.documentId })
      .from(contentItem)
      .where(
        and(
          targetParentId === null ? isNull(contentItem.parentId) : eq(contentItem.parentId, targetParentId),
          // Why: Root pages of every site have no parent, so without the site a reorder here would renumber other sites.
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
  await (reparent ? withUrlTracking(db, item, move) : move());
  announceDeliveryChange(db, item.siteId, "moved", documentId);
}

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

async function loadAnyState(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<typeof contentItem.$inferSelect> {
  const rows = await db.select().from(contentItem).where(eq(contentItem.documentId, documentId)).limit(1);
  const item = rows[0];
  if (!item) throw Errors.notFound("Content");
  if (item.siteId !== ctx.siteId) throw Errors.notFound("Content");
  if (!ctx.siteWide && !ctx.sections.includes(item.sectionId ?? item.documentId)) {
    throw Errors.forbidden("Out of scope for this content");
  }
  return item;
}

export async function softDelete(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<{ trashed: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAuthorized(db, ctx, documentId);

  const now = new Date();
  const result = await withUrlTracking(db, item, () => db.transaction(async (tx) => {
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
    // Why: The ETag comes from cv, so without a new one a CDN keeps serving the trashed pages.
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

export async function restoreContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<{ restored: number }> {
  requirePermission(ctx, "content.delete");
  const item = await loadAnyState(db, ctx, documentId);
  if (!item.deletedAt) throw Errors.conflict("Item is not in the trash");
  if (item.parentId) {
    const p = await db.select({ deletedAt: contentItem.deletedAt }).from(contentItem).where(eq(contentItem.documentId, item.parentId)).limit(1);
    if (p[0]?.deletedAt) throw Errors.conflict("Restore the parent page first");
  }
  await assertGlobalSingleton(db, await getContentType(db, item.type), item.siteId, item.documentId);

  // Why: Pages trashed separately have another timestamp and must stay in the trash.
  const ts = item.deletedAt;
  return db.transaction(async (tx) => {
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

async function assertRestoredSlugsFree(tx: Transaction, item: typeof contentItem.$inferSelect): Promise<void> {
  // Why: Trashing demotes the live row, so looking only for a draft or live row misses pages published without a draft.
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
