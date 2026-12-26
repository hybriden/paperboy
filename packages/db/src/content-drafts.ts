import type { ContentDetail, ContentTypeDef, CreateContentRequest, UpdateContentRequest } from "@paperboy/shared";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database, Transaction } from "./client.js";
import { assertSlugUnique, autoSlug, computePath, slugTakenBySibling, withSiblingSlugLock } from "./content-paths.js";
import { rebuildReferences } from "./content-references.js";
import { loadTypeRegistry, prepareDraftData, requireType } from "./content-validation.js";
import { currentPublished, latestVersion, latestVersionAnyLocale, nextVersionNumber } from "./content-variants.js";
import { Errors } from "./errors.js";
import { auditLog, contentItem, contentVersion } from "./schema.js";
import { type AccessContext, loadAuthorized, requirePermission } from "./scope.js";
import { isUniqueViolation } from "./unique-violation.js";

async function listedTypeOf(db: Database, parentDocumentId: string): Promise<string | null> {
  const rows = await db
    .select({ data: contentVersion.data })
    .from(contentVersion)
    .where(eq(contentVersion.documentId, parentDocumentId))
    .orderBy(desc(contentVersion.versionNumber))
    .limit(1);
  const listed = rows[0]?.data?.listedType;
  return typeof listed === "string" && listed ? listed : null;
}

export async function assertGlobalSingleton(db: Database, type: ContentTypeDef, siteId: string, exceptDocumentId?: string): Promise<void> {
  if (type.kind !== "global") return;
  const existing = await db
    .select({ documentId: contentItem.documentId })
    .from(contentItem)
    .where(
      and(
        eq(contentItem.type, type.name),
        eq(contentItem.siteId, siteId),
        isNull(contentItem.deletedAt),
        exceptDocumentId ? ne(contentItem.documentId, exceptDocumentId) : undefined,
      ),
    )
    .limit(1);
  if (existing[0]) {
    throw Errors.conflict(
      `A '${type.name}' global already exists in this site (${existing[0].documentId}) — globals are singletons and delivery would ignore a second one. Edit the existing one instead.`,
    );
  }
}

export async function createContent(
  db: Database,
  ctx: AccessContext,
  req: CreateContentRequest,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.create");

  let sectionId: string | null = null;
  let parent: typeof contentItem.$inferSelect | null = null;
  if (req.parentId) {
    parent = await loadAuthorized(db, ctx, req.parentId);
    sectionId = parent.sectionId ?? parent.documentId;
  }

  const listedType = req.parentId ? await listedTypeOf(db, req.parentId) : null;
  const typeName = req.type ?? listedType;
  if (!typeName) throw Errors.badRequest("A content type is required (no parent list page to infer it from)");
  if (
    req.type &&
    listedType &&
    req.type !== listedType &&
    (ctx.via === "mcp" || ctx.via === "agent") &&
    !req.allowTypeMismatch
  ) {
    throw Errors.validation(
      `The parent list page lists '${listedType}', but you are creating a '${req.type}' — it would publish but NEVER appear on that list page. ` +
        `Create a '${listedType}' instead (omit the type to inherit it), choose a different parent, ` +
        `or pass allowTypeMismatch: true if a sub-page of another type is intended.`,
    );
  }
  const reg = await loadTypeRegistry(db, ctx.siteId);
  const type = requireType(reg, typeName);

  const documentId = nanoid(24);
  const effectiveSection = sectionId ?? documentId;
  if (!ctx.siteWide && !ctx.sections.includes(effectiveSection)) {
    throw Errors.forbidden("Cannot create content outside your sections");
  }

  const effectiveSiteId = parent ? parent.siteId : ctx.siteId;

  await assertGlobalSingleton(db, type, effectiveSiteId);

  // Why: Validated before anything is inserted, so a refusal leaves no empty item; these reads must not run in the transaction.
  const defaults = Object.fromEntries(type.fields.filter((f) => f.type === "boolean" && f.defaultValue !== undefined).map((f) => [f.name, f.defaultValue]));
  const initial = { ...defaults, ...req.data };
  const data = Object.keys(initial).length ? await prepareDraftData(db, ctx, type, reg, effectiveSiteId, req.locale, initial, req.allowLanguageMismatch) : {};

  await withSiblingSlugLock(db, { kind: type.kind, siteId: effectiveSiteId, parentId: req.parentId }, req.locale, async (tx) => {
    const maxSort = await tx
      .select({ m: sql<number>`coalesce(max(${contentItem.sortIndex}), -1)` })
      .from(contentItem)
      .where(
        and(
          req.parentId ? eq(contentItem.parentId, req.parentId) : isNull(contentItem.parentId),
          eq(contentItem.siteId, effectiveSiteId),
        ),
      );
    await tx.insert(contentItem).values({
      documentId,
      type: type.name,
      kind: type.kind,
      parentId: req.parentId,
      sortIndex: (maxSort[0]?.m ?? -1) + 1,
      sectionId: effectiveSection,
      siteId: effectiveSiteId,
      createdBy: ctx.userId,
    });
    if (req.slug && type.kind === "page" && (await slugTakenBySibling(tx, documentId, req.parentId, req.locale, req.slug, effectiveSiteId))) {
      throw Errors.conflict(`The URL segment '${req.slug}' is already used by a sibling page — choose another slug.`);
    }
    await tx.insert(contentVersion).values({
      documentId,
      locale: req.locale,
      status: "draft",
      isCurrentPublished: false,
      versionNumber: 1,
      name: req.name,
      slug: req.slug ?? (type.kind === "page" ? await autoSlug(tx, documentId, req.parentId, req.locale, req.name, effectiveSiteId) : null),
      displayInNav: true,
      data,
      cv: 0,
      createdBy: ctx.userId,
      createdVia: ctx.via ?? null,
      needsReview: ctx.via === "mcp" || ctx.via === "agent",
    });
    if (req.data) await rebuildReferences(tx, documentId, req.locale, type, data, reg.blockTypes);
  });
  if (req.data) await recordRichTextCoercion(db, ctx, documentId, req.locale, type, req.data, data);

  return getContent(db, ctx, documentId, req.locale);
}

export async function getContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.read");
  return contentDetail(db, await loadAuthorized(db, ctx, documentId, "read"), loc);
}

async function contentDetail(db: Database, item: typeof contentItem.$inferSelect, loc: string): Promise<ContentDetail> {
  const documentId = item.documentId;
  const urlPathP = item.kind === "page" ? computePath(db, documentId, loc) : Promise.resolve(null);
  urlPathP.catch(() => undefined); // Why: The code below may throw before awaiting this, which would leave an unhandled rejection.
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));

  const draft = rows.find((r) => r.status === "draft");
  const published = rows.find((r) => r.isCurrentPublished);
  const working = draft ?? published ?? rows[0];

  if (!working) {
    const anyName = await db
      .select({ name: contentVersion.name })
      .from(contentVersion)
      .where(eq(contentVersion.documentId, documentId))
      .orderBy(desc(contentVersion.versionNumber))
      .limit(1);
    return {
      documentId: item.documentId,
      type: item.type,
      kind: item.kind,
      parentId: item.parentId,
      sortIndex: item.sortIndex,
      locale: loc,
      status: "draft",
      hasUnpublishedChanges: false,
      versionNumber: 0,
      name: anyName[0]?.name ?? "Untitled",
      slug: null,
      urlPath: null,
      displayInNav: true,
      data: {},
      publishAt: null,
      expireAt: null,
      updatedAt: new Date().toISOString(),
      updatedBy: null,
      updatedVia: null,
      needsReview: false,
      revision: 0,
    };
  }

  const urlPath = await urlPathP;
  return {
    documentId: item.documentId,
    type: item.type,
    kind: item.kind,
    parentId: item.parentId,
    sortIndex: item.sortIndex,
    locale: loc,
    status: published ? "published" : "draft",
    hasUnpublishedChanges: Boolean(draft),
    versionNumber: working.versionNumber,
    name: working.name,
    slug: working.slug,
    urlPath,
    displayInNav: working.displayInNav,
    data: working.data,
    publishAt: working.publishAt ? working.publishAt.toISOString() : null,
    expireAt: working.expireAt ? working.expireAt.toISOString() : null,
    updatedAt: working.createdAt.toISOString(),
    updatedBy: working.createdBy,
    updatedVia: working.createdVia ?? null,
    needsReview: working.needsReview,
    // Why: 0 means there is no draft yet: a published row's own revision here would let a save target the wrong row.
    revision: draft ? draft.revision : 0,
  };
}

async function workingData(
  db: Database,
  documentId: string,
  loc: string,
): Promise<{ data: Record<string, unknown>; draftRevision: number }> {
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));
  const draft = rows.find((r) => r.status === "draft");
  const published = rows.find((r) => r.isCurrentPublished);
  // Why: An unpublished or restored page has neither draft nor live row, and merging onto {} would keep only the patch.
  return {
    data: (draft ?? published ?? rows[0])?.data ?? {},
    draftRevision: draft?.revision ?? 0,
  };
}

class MergeBaseMoved extends Error {}
const MERGE_ATTEMPTS = 5;

export async function updateContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  req: UpdateContentRequest,
): Promise<ContentDetail> {
  // Why: The merge is pinned to the revision it read; without that, two overlapping saves both succeed and one field is lost.
  for (let attempt = 1; ; attempt++) {
    try {
      return await updateContentOnce(db, ctx, documentId, loc, req);
    } catch (err) {
      if (!(err instanceof MergeBaseMoved)) throw err;
      if (attempt >= MERGE_ATTEMPTS) {
        throw Errors.conflict(
          "This content kept changing while your merge was being applied (other writes landed in between). " +
            "Nothing was saved. Retry the same update — merge: true re-reads the current draft each time.",
        );
      }
    }
  }
}

async function updateContentOnce(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  req: UpdateContentRequest,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.update");
  const [item, reg] = await Promise.all([loadAuthorized(db, ctx, documentId), loadTypeRegistry(db, ctx.siteId)]);
  const type = requireType(reg, item.type);

  const base = await workingData(db, documentId, loc);
  const merged = req.merge ? { ...base.data, ...req.data } : req.data;
  const pinnedRevision = req.merge && req.revision === undefined ? base.draftRevision : undefined;
  const data = await prepareDraftData(db, ctx, type, reg, item.siteId, loc, merged, req.allowLanguageMismatch, base.data);

  await recordRichTextCoercion(db, ctx, documentId, loc, type, merged, data);

  await withSiblingSlugLock(db, item, loc, async (tx) => {
    if (item.kind === "page" && req.slug) {
      await assertSlugUnique(tx, documentId, item.parentId, loc, req.slug);
    }

    const [draft] = await tx
      .select()
      .from(contentVersion)
      .where(
        and(
          eq(contentVersion.documentId, documentId),
          eq(contentVersion.locale, loc),
          eq(contentVersion.status, "draft"),
        ),
      )
      .limit(1);
    const write: DraftWrite = { ctx, item, loc, req, data, pinnedRevision };
    if (draft) await updateDraft(tx, write, draft);
    else await insertDraft(tx, write);

    await rebuildReferences(tx, documentId, loc, type, data, reg.blockTypes);
  });
  return contentDetail(db, item, loc);
}

interface DraftWrite {
  ctx: AccessContext;
  item: typeof contentItem.$inferSelect;
  loc: string;
  req: UpdateContentRequest;
  data: Record<string, unknown>;
  pinnedRevision: number | undefined;
}

const writtenByAgent = (ctx: AccessContext): boolean => ctx.via === "mcp" || ctx.via === "agent";

async function backfillSlug(tx: Transaction, { item, loc, req }: DraftWrite, currentSlug: string | null, name: string): Promise<string | null> {
  return req.slug === undefined && currentSlug === null && item.kind === "page"
    ? autoSlug(tx, item.documentId, item.parentId, loc, name)
    : currentSlug;
}

async function updateDraft(tx: Transaction, write: DraftWrite, draft: typeof contentVersion.$inferSelect): Promise<void> {
  const { ctx, item, loc, req, data, pinnedRevision } = write;
  const expectedRevision = req.revision ?? pinnedRevision;
  const name = req.name ?? draft.name;
  const slug = req.slug !== undefined ? req.slug : await backfillSlug(tx, write, draft.slug, name);
  // Why: The revision is matched in the UPDATE itself: with a check before it, two saves could both pass and one overwrite the other.
  const updated = await tx
    .update(contentVersion)
    .set({
      name,
      slug,
      displayInNav: req.displayInNav ?? draft.displayInNav,
      data,
      revision: sql`${contentVersion.revision} + 1`,
      createdBy: ctx.userId,
      createdAt: new Date(),
      createdVia: ctx.via ?? null,
      needsReview: writtenByAgent(ctx),
      ...(scheduleSurvivesEdit(ctx) ? {} : { publishAt: null }),
    })
    .where(
      and(
        eq(contentVersion.id, draft.id),
        expectedRevision === undefined ? undefined : eq(contentVersion.revision, expectedRevision),
      ),
    )
    .returning({ id: contentVersion.id });
  if (updated[0]) return;
  if (pinnedRevision !== undefined) throw new MergeBaseMoved();
  throw Errors.conflict(
    `This content was changed by someone else since you loaded it (revision ${req.revision} is no longer current). ` +
      `Your save was refused so their work isn't overwritten. ` +
      `Re-read the content (GET /manage/content/${item.documentId}?locale=${loc}), re-apply your change to the fresh data, and save again with the new revision. ` +
      `To patch a single field without a revision conflict, send merge: true — it merges over whatever is current.`,
  );
}

async function insertDraft(tx: Transaction, write: DraftWrite): Promise<void> {
  const { ctx, item, loc, req, data, pinnedRevision } = write;
  const { documentId } = item;
  // Why: A revision with no draft left is stale: inserting it would bring old text back over a published or discarded draft.
  if (pinnedRevision !== undefined && pinnedRevision !== 0) throw new MergeBaseMoved();
  if (req.revision !== undefined && req.revision !== 0) {
    throw Errors.conflict(
      `The draft you were editing no longer exists — it was published or discarded since you loaded it (revision ${req.revision} is gone). ` +
        `Your save was refused so it can't overwrite the newer state. ` +
        `Re-read the content (GET /manage/content/${documentId}?locale=${loc}), re-apply your change, and save again with the revision it returns.`,
    );
  }
  const maxV = await nextVersionNumber(tx, documentId, loc);
  const sameLocale = (await currentPublished(tx, documentId, loc)) ?? (await latestVersion(tx, documentId, loc));
  const fork = sameLocale ? null : await latestVersionAnyLocale(tx, documentId);
  const base = sameLocale ?? fork;
  const name = req.name ?? base?.name ?? "Untitled";
  const slug = req.slug !== undefined ? req.slug : await seededSlug(tx, write, sameLocale, fork, name);
  try {
    await tx.insert(contentVersion).values({
      documentId,
      locale: loc,
      status: "draft",
      isCurrentPublished: false,
      versionNumber: maxV,
      name,
      slug,
      displayInNav: req.displayInNav ?? base?.displayInNav ?? true,
      data,
      createdBy: ctx.userId,
      createdVia: ctx.via ?? null,
      needsReview: writtenByAgent(ctx),
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      if (pinnedRevision !== undefined) throw new MergeBaseMoved();
      throw Errors.conflict("A draft for this locale was just created by a concurrent edit — re-read the content and retry your update.");
    }
    throw err;
  }
}

type VersionIdentity = { slug: string | null } | null;

async function seededSlug(tx: Transaction, write: DraftWrite, sameLocale: VersionIdentity, fork: VersionIdentity, name: string): Promise<string | null> {
  const { item, loc, req } = write;
  if (sameLocale || !fork) return backfillSlug(tx, write, sameLocale?.slug ?? null, name);
  if (req.name !== undefined || !fork.slug) {
    return item.kind === "page" ? autoSlug(tx, item.documentId, item.parentId, loc, name) : null;
  }
  return (await slugTakenBySibling(tx, item.documentId, item.parentId, loc, fork.slug))
    ? autoSlug(tx, item.documentId, item.parentId, loc, name)
    : fork.slug;
}

export async function copyVariant(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  fromLocale: string,
  toLocale: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.update");
  if (fromLocale === toLocale) throw Errors.badRequest("fromLocale and toLocale are the same — nothing to copy");
  const item = await loadAuthorized(db, ctx, documentId);
  const src =
    (await db
      .select()
      .from(contentVersion)
      .where(
        and(
          eq(contentVersion.documentId, documentId),
          eq(contentVersion.locale, fromLocale),
          eq(contentVersion.status, "draft"),
        ),
      )
      .limit(1))[0] ??
    (await currentPublished(db, documentId, fromLocale)) ??
    (await latestVersion(db, documentId, fromLocale));
  if (!src) throw Errors.notFound(`No '${fromLocale}' version of this document`);
  const slugFree =
    src.slug == null || !(await slugTakenBySibling(db, documentId, item.parentId, toLocale, src.slug));
  const names = new Set(requireType(await loadTypeRegistry(db, ctx.siteId), item.type).fields.map((f) => f.name));
  const data = Object.fromEntries(Object.entries(src.data).filter(([k]) => names.has(k)));
  return updateContent(db, ctx, documentId, toLocale, {
    name: src.name,
    ...(slugFree && src.slug != null ? { slug: src.slug } : {}),
    displayInNav: src.displayInNav,
    data,
    merge: false,
  });
}

function richTextInputKind(raw: unknown): string {
  if (typeof raw === "string") return "markdown-string";
  return Array.isArray(raw) ? "array" : "doc-normalized";
}

async function recordRichTextCoercion(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  type: ContentTypeDef,
  rawData: Record<string, unknown>,
  coercedData: Record<string, unknown>,
): Promise<void> {
  const fields = type.fields
    .filter((f) => f.type === "richtext" && f.name in rawData)
    .map((f) => {
      const raw = rawData[f.name];
      if (raw == null) return null;
      const isString = typeof raw === "string";
      const changed = JSON.stringify(raw) !== JSON.stringify(coercedData[f.name]);
      if (!isString && !changed) return null;
      return {
        field: f.name,
        inputKind: richTextInputKind(raw),
        input: JSON.stringify(raw).slice(0, 600),
      };
    })
    .filter((x): x is { field: string; inputKind: string; input: string } => x != null);
  if (!fields.length) return;
  try {
    await db.insert(auditLog).values({
      actorUserId: ctx.userId ?? null,
      action: "content.richtext_coerced",
      documentId,
      locale: loc,
      ip: ctx.via === "mcp" ? "mcp" : (ctx.via ?? null),
      detail: { fields },
    });
  } catch {
    // Why: This log entry is only for forensics, so failing to write it must never break the save.
  }
}

// Why: A schedule publishes whatever the draft holds when it fires, so an edit by someone who may not publish must cancel it.
export function scheduleSurvivesEdit(ctx: AccessContext): boolean {
  return ctx.via !== "mcp" && ctx.via !== "agent" && ctx.permissions.includes("content.publish");
}
