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

/* ------------------------------- create ----------------------------------- */

/**
 * The `listedType` a ListPage declares (the content type it lists), or null
 * when the parent isn't a list page / has no listedType set. Read from any
 * version (listedType is non-localized).
 */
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

/**
 * A global is a per-site singleton: delivery serves the lowest id, so a second
 * live one would save fine and simply never be delivered. Every door that brings
 * a live global into a site — create, duplicate, restore — asks this.
 */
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

  // A ListPage parent declares the type it lists (listedType). Children of a
  // DIFFERENT type publish fine but never appear on the list page — invisible
  // content (2026-06-07: "an article per repo under Projects" created BlogPosts
  // under an ArticlePage list; none showed up). So the listed type is the
  // source of truth here:
  //  - type omitted    → inherit listedType (safe default, rule 5)
  //  - type mismatched  → refuse for agent provenance with a self-teaching
  //    error + an allowTypeMismatch escape hatch; humans (deliberate sub-pages)
  //    are never blocked.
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
  // A new top-level item is its own section.
  const effectiveSection = sectionId ?? documentId;
  if (!ctx.siteWide && !ctx.sections.includes(effectiveSection)) {
    throw Errors.forbidden("Cannot create content outside your sections");
  }

  // Children inherit the parent's site (loadAuthorized already confirmed the
  // parent is in the active site); a new root belongs to the active site.
  const effectiveSiteId = parent ? parent.siteId : ctx.siteId;

  await assertGlobalSingleton(db, type, effectiveSiteId);

  // Initial field values take the same verdict an update would (one chokepoint),
  // BEFORE anything is inserted — a 422 leaves no shell behind. Validation reads
  // must not run inside the transaction below (see Queryable).
  // A boolean's defaultValue seeds a NEW item, once; what the caller sent wins.
  // Existing items never get it (a field added to a type in use stays unset).
  const defaults = Object.fromEntries(type.fields.filter((f) => f.type === "boolean" && f.defaultValue !== undefined).map((f) => [f.name, f.defaultValue]));
  const initial = { ...defaults, ...req.data };
  const data = Object.keys(initial).length ? await prepareDraftData(db, ctx, type, reg, effectiveSiteId, req.locale, initial, req.allowLanguageMismatch) : {};

  // Atomic create under the sibling-slug lock (S2-M9 TOCTOU). autoSlug runs inside
  // the tx and sees this row's own uncommitted item (so knownSiteId is passed) plus
  // committed siblings.
  await withSiblingSlugLock(db, { kind: type.kind, siteId: effectiveSiteId, parentId: req.parentId }, req.locale, async (tx) => {
    // APPEND after the existing siblings. A fixed sortIndex 0 sent every new
    // child to the FRONT of any manually curated order (and left automated
    // containers with an all-zero, insertion-ordered tree).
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
    // A caller-chosen page slug must be unique among siblings, checked under the
    // same advisory lock that serializes autoSlug.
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
      // Pages get a URL segment from their name right away (CMS-12 style) —
      // uniquified among siblings; editors can change it in the URL chip.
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

/* ------------------------------ read (mgmt) ------------------------------- */

/**
 * Management read: returns the WORKING perspective for the editor — the draft
 * if one exists, otherwise the current published version. Falls back across the
 * locale chain only for read display when the requested locale has no version.
 */
export async function getContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.read");
  return contentDetail(db, await loadAuthorized(db, ctx, documentId, "read"), loc);
}

/** getContent's body, for an item this request has already authorized. */
async function contentDetail(db: Database, item: typeof contentItem.$inferSelect, loc: string): Promise<ContentDetail> {
  const documentId = item.documentId;
  // The versions and the page's URL at once (independent reads).
  const urlPathP = item.kind === "page" ? computePath(db, documentId, loc) : Promise.resolve(null);
  urlPathP.catch(() => undefined); // awaited below unless the variant is missing
  const rows = await db
    .select()
    .from(contentVersion)
    .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc)))
    .orderBy(desc(contentVersion.versionNumber));

  const draft = rows.find((r) => r.status === "draft");
  const published = rows.find((r) => r.isCurrentPublished);
  // Working perspective: draft, else live published, else the latest version
  // (e.g. an unpublished item is no longer live but is still editable).
  const working = draft ?? published ?? rows[0];

  if (!working) {
    // No variant exists for this locale yet — return a blank, NON-persisted
    // draft scaffold so the editor can create the translation. The first save
    // (updateContent) materialises the row.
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
      // Nothing stored for this locale yet, so there is no draft to conflict
      // with; the first save inserts (and races on the one-draft index instead).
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
    // The token belongs to the DRAFT row (the only row updateContent mutates in
    // place). When there is no draft yet, 0 means "expect an insert" — matching a
    // published row's own revision here would let a save target the wrong row.
    revision: draft ? draft.revision : 0,
  };
}

/** The working data a merge patches, plus the draft revision it was read at (0 = no draft). */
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
  // Unpublished, expired or restored from trash: no draft and no live row, but
  // the latest version is what the editor sees and what the new draft seeds
  // from (name, slug). Merging onto {} kept only the patch.
  return {
    data: (draft ?? published ?? rows[0])?.data ?? {},
    draftRevision: draft?.revision ?? 0,
  };
}

/** Internal: the draft a revision-less merge was based on moved before its write landed. */
class MergeBaseMoved extends Error {}
const MERGE_ATTEMPTS = 5;

export async function updateContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  req: UpdateContentRequest,
): Promise<ContentDetail> {
  // A merge without an explicit revision means "apply my patch over whatever is
  // current". It pins the revision it merged onto, so a write that lands in
  // between is detected instead of overwritten, and re-merges over the fresh
  // draft. Without the pin, two overlapping set_field calls both returned 200
  // and one field was silently lost.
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
  // The type registry loads while the item is authorized (in the same site).
  const [item, reg] = await Promise.all([loadAuthorized(db, ctx, documentId), loadTypeRegistry(db, ctx.siteId)]);
  const type = requireType(reg, item.type);

  // Merge mode: shallow-merge the patch over the current working data so a
  // caller can change one field without round-tripping the whole map.
  const base = await workingData(db, documentId, loc);
  const merged = req.merge ? { ...base.data, ...req.data } : req.data;
  const pinnedRevision = req.merge && req.revision === undefined ? base.draftRevision : undefined;
  const data = await prepareDraftData(db, ctx, type, reg, item.siteId, loc, merged, req.allowLanguageMismatch, base.data);

  // Forensic trail (2026-06-08): a richtext "body" that arrives as a Markdown
  // string (set_field) or as a doc-ish value gets transformed by the coercion
  // chokepoint into the stored TipTap doc. If that transform is ever wrong, the
  // bad draft is overwritten by the next save and the original input is lost —
  // the incident becomes undiagnosable. Record a durable, truncated breadcrumb
  // of the RAW input whenever coercion did real work on a richtext field, so a
  // future "malformed body" report is reproducible from the audit log alone.
  await recordRichTextCoercion(db, ctx, documentId, loc, type, merged, data);

  await withSiblingSlugLock(db, item, loc, async (tx) => {
    // URL segments must be unique among page siblings (per locale) so paths are unambiguous.
    if (item.kind === "page" && req.slug) {
      await assertSlugUnique(tx, documentId, item.parentId, loc, req.slug);
    }

    // Find or create the working draft (single-draft invariant).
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
  // Authorized for WRITE above (stricter than getContent's read); no re-check.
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

// Backfill a missing URL segment from the name when the caller doesn't
// address the slug at all (existing slugs are never touched — URL stability).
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
  // Optimistic concurrency (see migration 0016). The revision match lives in the
  // WHERE clause, not in a JS comparison against the row we read above: two
  // concurrent saves would both pass a check-then-write and the second would
  // still clobber. Matching in the UPDATE makes the loser affect zero rows.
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
      // Provenance: an agent (mcp) write flags the draft for human review; a
      // human (web) write clears it — the human has seen the content.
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
  // Self-teaching (rule #2): name the cause, the surface that moved it, and
  // the one-step recovery. This message is what an editor and an agent both
  // read to recover, so it has to carry the whole recipe.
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
  // Reaching the INSERT branch means there is NO draft row right now. A caller
  // that asserted a specific non-zero revision was therefore looking at a draft
  // that has since been consumed — published (promoted away) or discarded
  // (deleted) — so its snapshot is stale and this branch would silently
  // re-insert it, regressing the live page on the next publish. `revision: 0` is
  // the honest "I know there is no draft" and is still accepted (getContent
  // reports 0 for a draft-less document), as is omitting it entirely.
  if (pinnedRevision !== undefined && pinnedRevision !== 0) throw new MergeBaseMoved();
  if (req.revision !== undefined && req.revision !== 0) {
    throw Errors.conflict(
      `The draft you were editing no longer exists — it was published or discarded since you loaded it (revision ${req.revision} is gone). ` +
        `Your save was refused so it can't overwrite the newer state. ` +
        `Re-read the content (GET /manage/content/${documentId}?locale=${loc}), re-apply your change, and save again with the revision it returns.`,
    );
  }
  // No working draft yet (editing a published OR an unpublished item): seed a
  // draft from the best available base — the live published version, else the
  // latest version of any status. Using the latest version is what prevents an
  // unpublished page (no current-published row) from losing its name/slug on
  // the next edit.
  const maxV = await nextVersionNumber(tx, documentId, loc);
  const sameLocale = (await currentPublished(tx, documentId, loc)) ?? (await latestVersion(tx, documentId, loc));
  // First write in a NEW locale: fork identity (name/slug/nav) from the newest
  // version in any other locale — never the "Untitled" placeholder. An agent
  // that writes fields without addressing the name otherwise publishes a
  // placeholder (2026-06-06 incident: nb forked as "Untitled", went live at
  // /untitled while the en draft held the real name).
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
    // A concurrent write seeded the single working draft first (the
    // content_version_one_draft partial unique index held the invariant). Turn
    // the raw 23505 into a self-teaching 409 instead of an opaque 500 (S2-L5).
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
    // Forking with an explicit name (or no source slug): the URL follows the
    // name the caller chose for THIS locale, not the source locale's slug.
    return item.kind === "page" ? autoSlug(tx, item.documentId, item.parentId, loc, name) : null;
  }
  // Inherit the source locale's slug (it may be editor-customised), unless a
  // sibling in this locale already uses it — then re-derive from the name.
  return (await slugTakenBySibling(tx, item.documentId, item.parentId, loc, fork.slug))
    ? autoSlug(tx, item.documentId, item.parentId, loc, name)
    : fork.slug;
}

/**
 * Copy a document's working variant (draft, else live published, else latest)
 * from one locale to another, server-side and atomically — name, slug and the
 * ENTIRE data map. Exists because "re-send the data yourself" recovery is how
 * content gets lost: after a language-guard refusal, a real agent re-typed
 * only 4 of 9 fields into the right branch and published an article without
 * its body (2026-06-07). Goes through updateContent, so coercion, validation
 * and the single-draft invariant all apply; slug collisions in the target
 * locale fall back to auto-derivation from the name.
 */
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
  // Keep the source slug when it is free among the target locale's siblings;
  // otherwise let updateContent derive a unique one from the name.
  const slugFree =
    src.slug == null || !(await slugTakenBySibling(db, documentId, item.parentId, toLocale, src.slug));
  // Only declared fields travel: a stray stored key would be refused as unknown in the target (#79).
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

/**
 * Durable forensic breadcrumb for richtext coercion. Records the RAW (pre-
 * coercion) input of any richtext field that the chokepoint actually
 * transformed — a Markdown string parsed into a doc, or a doc-ish value
 * normalized to the editor schema. A clean doc stored unchanged is NOT logged
 * (no transform, no risk). Truncated so the audit row stays small. Append-only;
 * best-effort (a logging failure must never fail the write).
 */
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
      if (!isString && !changed) return null; // already a clean doc, stored verbatim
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
    // forensics are best-effort — never break a content write to log one
  }
}

/**
 * A pending scheduled publish belongs to the draft ROW, so the ticker publishes
 * whatever the draft holds when it fires. The schedule may therefore survive an
 * edit only when the editor could have published that text themselves: a human
 * holding content.publish. An Author's or an agent's edit cancels it — otherwise
 * it rides an Editor's schedule to production without anyone who may publish
 * (or review) having seen it.
 */
export function scheduleSurvivesEdit(ctx: AccessContext): boolean {
  return ctx.via !== "mcp" && ctx.via !== "agent" && ctx.permissions.includes("content.publish");
}
