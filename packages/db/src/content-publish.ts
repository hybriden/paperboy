import { type ContentDetail, dataSchemaFor, duplicateFieldKeys, isFormType } from "@paperboy/shared";
import { and, asc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { nextCv } from "./cache-version.js";
import type { Database } from "./client.js";
import { getContent } from "./content-drafts.js";
import { assertSlugUnique, computePath, withSiblingSlugLock } from "./content-paths.js";
import { getContentType } from "./content-type-store.js";
import { assertAllowedTypes, branchLanguageMismatch, failedFields, formatValidation, loadTypeRegistry, requireType } from "./content-validation.js";
import { currentPublished, latestVersion } from "./content-variants.js";
import { Errors } from "./errors.js";
import { trackUrlChanges } from "./redirects.js";
import { auditLog, contentItem, contentVersion, DEFAULT_SITE_ID } from "./schema.js";
import { type AccessContext, loadAuthorized, requirePermission } from "./scope.js";
import { getAgentReviewRequired } from "./site.js";
import { isUniqueViolation } from "./unique-violation.js";
import { dispatchWebhooks, markDeliveryChanged } from "./webhooks.js";

/* -------------------------------- publish --------------------------------- */

/** Strict pre-publish checks: full validation, placement rules, sibling slug uniqueness. */
async function assertDraftPublishable(
  db: Database,
  item: typeof contentItem.$inferSelect,
  loc: string,
  draft: typeof contentVersion.$inferSelect,
): Promise<void> {
  const reg = await loadTypeRegistry(db, item.siteId);
  const type = requireType(reg, item.type);
  const parsed = dataSchemaFor(type, true, reg.blockTypes).safeParse(draft.data);
  if (!parsed.success) {
    // Tell the (often agentic) caller HOW to recover, not just what's wrong:
    // the draft is salvageable with a partial update — no need to rebuild it.
    throw Errors.validation(
      formatValidation(parsed.error) +
        " — the DRAFT is missing/has invalid fields (drafts save with relaxed validation; publish is strict)." +
        " Fix it with update_content using merge:true and ONLY the offending fields, then publish again.",
      failedFields(parsed.error),
    );
  }
  await assertAllowedTypes(db, type, draft.data, item.siteId, reg);
  // Placeholder names are never publishable (agent-API rule 1: no
  // garbage-in-success-out). "Untitled" is the auto-default a version gets when
  // nobody ever set its name — publishing one put a live page at /untitled
  // titled "Untitled" (2026-06-06 incident). Self-teaching per rule 2.
  if (/^Untitled( \(copy\))?$/.test(draft.name)) {
    throw Errors.validation(
      `This ${loc} version is still named "${draft.name}" — the auto-placeholder, not a real name. ` +
        `Set the real name first via update_content {documentId, locale: "${loc}", name: "<the title>"} ` +
        `(or set_field {field: "name"}), then publish again.`,
    );
  }
  // A form stores one answer per key, so two fields sharing one means the
  // second never reaches a visitor — formSpecFrom keeps the first. The admin
  // warns while editing, but an agent writing over MCP/REST has no admin to
  // read: without this the publish succeeded and served a form missing a
  // question nobody was told about (agent-API rule 1, rule 2 for the wording).
  if (isFormType(item.type)) {
    const area = draft.data.fields;
    const clashes = [...duplicateFieldKeys(Array.isArray(area) ? area : [])];
    if (clashes.length > 0) {
      throw Errors.validation(
        `This form has two fields with the same key: ${clashes.map((k) => `"${k}"`).join(", ")}. ` +
          "A form stores one answer per key, so only the first field would reach visitors. " +
          "Give each field its own `name` in the fields area — e.g. \"email\" and \"workEmail\" " +
          "— then publish again. Labels may repeat; keys may not.",
      );
    }
  }
  // Early, unlocked sibling-slug check so a SCHEDULED publish fails at scheduling
  // time, not at go-live; promoteDraft re-checks under the lock before writing.
  if (item.kind === "page" && draft.slug) {
    await assertSlugUnique(db, item.documentId, item.parentId, loc, draft.slug);
  }
}

/** Internal: promoteDraft found nothing to promote; its transaction rolls back. */
class PromotionSkipped extends Error {}

/**
 * Core publish promotion (NO RBAC — callers authorize). Demotes the prior
 * current-published row and promotes `draftId` to live, allocating a fresh cv
 * atomically and clearing its scheduled publish_at. An expire_at still ahead is
 * preserved (it becomes the live row's expiry); one already past is cleared. Shared by the manual
 * publish route AND the scheduled-publish ticker. A page's URL segment is
 * re-checked against its siblings under the slug lock, on the row as it is NOW
 * (a concurrent save may have changed it since the caller read it).
 */
async function promoteDraft(
  db: Database,
  item: Pick<typeof contentItem.$inferSelect, "documentId" | "kind" | "siteId" | "parentId">,
  loc: string,
  /** The row the caller CHECKED: promoted only if it is still that revision. A
   *  save that lands between the checks and here would go live unchecked and,
   *  with agent review on, unreviewed. */
  checked: { id: number; revision: number },
  actorUserId: string | null,
  opts: { scheduledBy?: Date } = {},
): Promise<void> {
  const { documentId } = item;
  const draftId = checked.id;
  try {
    await withSiblingSlugLock(db, item, loc, async (tx) => {
      if (item.kind === "page") {
        const [row] = await tx.select({ slug: contentVersion.slug }).from(contentVersion).where(eq(contentVersion.id, draftId));
        if (row?.slug) await assertSlugUnique(tx, documentId, item.parentId, loc, row.slug);
      }
      // Allocate the cache-version atomically with the promotion.
      const cv = await nextCv(tx);
      // When the variant first went live is carried forward from any earlier
      // published version (unpublished since or not); the first publish sets it.
      const now = new Date();
      const [earlier] = await tx
        .select({ at: contentVersion.firstPublishedAt })
        .from(contentVersion)
        .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc), isNotNull(contentVersion.firstPublishedAt)))
        .orderBy(asc(contentVersion.firstPublishedAt))
        .limit(1);
      // Demote previous published row for this variant.
      await tx
        .update(contentVersion)
        .set({ isCurrentPublished: false })
        .where(
          and(
            eq(contentVersion.documentId, documentId),
            eq(contentVersion.locale, loc),
            eq(contentVersion.isCurrentPublished, true),
          ),
        );
      // Promote the draft to the live published version for this variant. An
      // expiry still ahead stays; one already past is cleared, or the row went
      // live hidden (delivery skips it) and the next tick unpublished it again.
      const promoted = await tx
        .update(contentVersion)
        .set({
          status: "published",
          isCurrentPublished: true,
          cv,
          createdBy: actorUserId,
          publishAt: null,
          expireAt: sql`case when ${contentVersion.expireAt} <= ${now.toISOString()}::timestamptz then null else ${contentVersion.expireAt} end`,
          publishedAt: now,
          firstPublishedAt: earlier?.at ?? now,
        })
        .where(
          and(
            eq(contentVersion.id, draftId),
            eq(contentVersion.revision, checked.revision),
            opts.scheduledBy
              ? and(eq(contentVersion.status, "draft"), lte(contentVersion.publishAt, opts.scheduledBy))
              : undefined,
          ),
        )
        .returning({ id: contentVersion.id });
      // Zero rows: the row is gone (discarded), was saved again after the checks,
      // or is no longer a due scheduled draft. Throwing rolls the demote back, so
      // the live version stays live.
      if (promoted.length === 0) throw new PromotionSkipped();
    });
  } catch (err) {
    if (err instanceof PromotionSkipped) {
      throw Errors.conflict("This draft changed while it was being published (saved again, discarded or unscheduled), so nothing was published — re-read it and publish again.");
    }
    // A concurrent publish promoted this variant first (content_version_one_published
    // held the single-published invariant). Self-teaching 409, not an opaque 500 (S2-L5).
    if (isUniqueViolation(err)) {
      throw Errors.conflict("This content was just published by a concurrent operation — re-read it and retry.");
    }
    throw err;
  }
}

/**
 * Agent-publish language/branch guard (2026-06-07: an agent wrote a Norwegian
 * article and published it into 'en' — a Norwegian post went live on the
 * English blog). Only fires for agent provenance (via mcp/agent); a HUMAN
 * pressing Publish has seen the content and is never second-guessed. Only
 * fires on a STRONG signal (see detectContentLanguage) — "unknown" passes.
 */
async function assertLanguageMatchesBranch(
  db: Database,
  item: typeof contentItem.$inferSelect,
  loc: string,
  draft: typeof contentVersion.$inferSelect,
): Promise<void> {
  const type = await getContentType(db, item.type);
  const mm = branchLanguageMismatch(type, draft.data, loc);
  if (!mm) return;
  throw Errors.validation(
    `This draft's text is ${mm.detected === "nb" ? "Norwegian (nb)" : "English (en)"}, but you are publishing the '${loc}' language branch — ` +
      `it would go live on the wrong site language. Move the WHOLE draft in one call: ` +
      `copy_variant {documentId, fromLocale: "${loc}", toLocale: "${mm.detected}"} (copies name, slug and EVERY field — do not re-type the data), ` +
      `then publish {locale: "${mm.detected}"}, then discard_draft {locale: "${loc}"} if this branch was created by mistake. ` +
      `If publishing ${mm.detected} text in '${loc}' is INTENDED, repeat publish with allowLanguageMismatch: true.`,
  );
}

/**
 * Fan a publish/unpublish out to the site's webhooks WITHOUT blocking the write.
 * Lives in the query layer so every surface that promotes or demotes a row —
 * REST, MCP, the scheduler — announces it; when only the manage route fired
 * these, an agent publish over MCP never triggered a rebuild. Per-hook failures
 * are recorded in webhook_delivery by dispatchWebhooks; only a failure to
 * dispatch at all is logged here.
 */
function announceContent(
  db: Database,
  event: "content.published" | "content.unpublished",
  item: { siteId: string; documentId: string; type: string; kind: string },
  loc: string,
  name: string,
  urlPath: string | null,
): void {
  void dispatchWebhooks(db, { event, siteId: item.siteId, documentId: item.documentId, type: item.type, kind: item.kind, locale: loc, name, urlPath, at: new Date().toISOString() }).catch(
    (err: unknown) => console.error(`[paperboy] ${event} webhook dispatch failed for ${item.documentId}:`, err),
  );
}

/** Run a change that may move a PAGE's public URL with redirect tracking —
 *  every changed URL in its subtree gets a 301 (redirects.ts). */
export function withUrlTracking<T>(db: Database, item: { kind: string; siteId: string; documentId: string }, change: () => Promise<T>): Promise<T> {
  return item.kind === "page" ? trackUrlChanges(db, item.siteId, item.documentId, change) : change();
}

export async function publishContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  opts?: { allowLanguageMismatch?: boolean },
): Promise<ContentDetail> {
  requirePermission(ctx, "content.publish");
  const item = await loadAuthorized(db, ctx, documentId);

  const draftRows = await db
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
  const draft = draftRows[0];

  await assertAgentReviewCleared(db, ctx, documentId, loc, draft);

  if (!draft) {
    // Unpublish → publish must round-trip. Unpublishing only demotes the live
    // row (no draft is left behind), so with no draft to promote, re-promote
    // the latest version of this variant instead of refusing.
    const latest = await latestVersion(db, documentId, loc);
    if (!latest || latest.isCurrentPublished) {
      throw Errors.conflict("Nothing to publish (no draft changes)");
    }
    await assertDraftPublishable(db, item, loc, latest);
    await withUrlTracking(db, item, () => promoteDraft(db, item, loc, latest, ctx.userId));
    const published = await getContent(db, ctx, documentId, loc);
    announceContent(db, "content.published", item, loc, published.name, published.urlPath);
    return published;
  }

  await assertDraftPublishable(db, item, loc, draft);
  // Agent provenance only — never second-guess a human editor.
  if ((ctx.via === "mcp" || ctx.via === "agent") && !opts?.allowLanguageMismatch) {
    await assertLanguageMatchesBranch(db, item, loc, draft);
  }
  await withUrlTracking(db, item, () => promoteDraft(db, item, loc, draft, ctx.userId));
  const published = await getContent(db, ctx, documentId, loc);
  announceContent(db, "content.published", item, loc, published.name, published.urlPath);
  return published;
}

/**
 * Agent-review gate (opt-in via Settings → Agent access): an agent cannot publish its
 * own unreviewed draft — a human must approve it first (or edit it, which
 * clears the flag). Self-teaching: the error tells the agent exactly what
 * unblocks it. Human publishes are never gated (publishing IS reviewing).
 * Every path that makes a draft live on an agent's behalf calls this.
 */
async function assertAgentReviewCleared(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  draft: { needsReview: boolean } | undefined,
): Promise<void> {
  if (ctx.via === "mcp" && draft?.needsReview && (await getAgentReviewRequired(db))) {
    throw Errors.forbidden(
      "This draft was written by an agent and the site requires human review before publishing " +
        "(Settings → Agent access → agent review). Ask a human to approve it in the editor, or via " +
        `POST /manage/content/${documentId}/review?locale=${loc}. The flag also clears when a human edits the draft.`,
    );
  }
}

/* ---------------------------- scheduled publish --------------------------- */

/**
 * Schedule a draft to publish at `publishAt` and/or expire at `expireAt`.
 * - future `publishAt`: the draft keeps the schedule; the ticker
 *   (runScheduledPublish) promotes it when due. Validated strictly NOW so a
 *   scheduled publish can't silently fail later.
 * - now/past `publishAt`: publishes immediately (carrying `expireAt`).
 * - null `publishAt`: (re)sets/clears expiry on the draft and/or the live
 *   published row, and cancels any pending scheduled publish.
 */
export async function schedulePublish(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
  opts: { publishAt: Date | null; expireAt: Date | null; allowLanguageMismatch?: boolean },
): Promise<ContentDetail> {
  requirePermission(ctx, "content.publish");
  const item = await loadAuthorized(db, ctx, documentId);
  const now = new Date();

  if (opts.expireAt && opts.publishAt && opts.expireAt <= opts.publishAt) {
    throw Errors.badRequest("Expiry must be after the publish time");
  }

  const draft = (
    await db
      .select()
      .from(contentVersion)
      .where(
        and(
          eq(contentVersion.documentId, documentId),
          eq(contentVersion.locale, loc),
          eq(contentVersion.status, "draft"),
        ),
      )
      .limit(1)
  )[0];

  // Future scheduled publish of the working draft.
  if (opts.publishAt && opts.publishAt > now) {
    if (!draft) throw Errors.conflict("Nothing to schedule (no draft changes)");
    await assertSchedulerMayPublish(db, ctx, item, loc, draft, opts.allowLanguageMismatch);
    await db
      .update(contentVersion)
      .set({ publishAt: opts.publishAt, expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, draft.id));
    return getContent(db, ctx, documentId, loc);
  }

  // Immediate publish (publishAt now/past), carrying the requested expiry.
  if (opts.publishAt) {
    if (!draft) throw Errors.conflict("Nothing to publish (no draft changes)");
    await assertSchedulerMayPublish(db, ctx, item, loc, draft, opts.allowLanguageMismatch);
    await db
      .update(contentVersion)
      .set({ publishAt: null, expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, draft.id));
    // Tracked like every publish: a slug the draft changed leaves its 301 and pings IndexNow.
    await withUrlTracking(db, item, () => promoteDraft(db, item, loc, draft, ctx.userId));
    announceContent(db, "content.published", item, loc, draft.name, item.kind === "page" ? await computePath(db, documentId, loc) : null);
    return getContent(db, ctx, documentId, loc);
  }

  // No publishAt: (re)set/clear expiry, cancel any pending scheduled publish.
  if (draft) {
    await db
      .update(contentVersion)
      .set({ publishAt: null, expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, draft.id));
  }
  const published = await currentPublished(db, documentId, loc);
  if (published) {
    await db
      .update(contentVersion)
      .set({ expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, published.id));
    markDeliveryChanged(db); // an expiry already past withdraws the live row now
  }
  if (!draft && !published) throw Errors.conflict("Nothing to schedule");
  return getContent(db, ctx, documentId, loc);
}

/** The publishContent gates, for the schedule paths (future AND immediate). */
async function assertSchedulerMayPublish(
  db: Database,
  ctx: AccessContext,
  item: typeof contentItem.$inferSelect,
  loc: string,
  draft: typeof contentVersion.$inferSelect,
  allowLanguageMismatch: boolean | undefined,
): Promise<void> {
  await assertAgentReviewCleared(db, ctx, item.documentId, loc, draft);
  await assertDraftPublishable(db, item, loc, draft);
  if ((ctx.via === "mcp" || ctx.via === "agent") && !allowLanguageMismatch) {
    await assertLanguageMatchesBranch(db, item, loc, draft);
  }
}

/**
 * Promote due scheduled drafts and expire due published rows. SYSTEM action (no
 * ctx): the schedule was authorized when set. Idempotent and safe to run on an
 * interval; fires the same publish/unpublish webhooks as the manual path. `now`
 * is injectable for tests.
 */
export async function runScheduledPublish(
  db: Database,
  now: Date = new Date(),
): Promise<{ published: number; expired: number; failed: number }> {
  let published = 0;
  let expired = 0;
  let failed = 0;

  // --- promote due scheduled drafts ---
  const due = await db
    .select()
    .from(contentVersion)
    .where(
      and(
        eq(contentVersion.status, "draft"),
        isNotNull(contentVersion.publishAt),
        lte(contentVersion.publishAt, now),
      ),
    );
  for (const d of due) {
    try {
      const item = (
        await db
          .select()
          .from(contentItem)
          .where(and(eq(contentItem.documentId, d.documentId), isNull(contentItem.deletedAt)))
          .limit(1)
      )[0];
      if (!item) {
        // Document gone/trashed — drop the stale schedule.
        await db.update(contentVersion).set({ publishAt: null }).where(eq(contentVersion.id, d.id));
        continue;
      }
      try {
        // The same strict checks a manual publish runs (validation, placement,
        // placeholder name, form keys, sibling slug) — "save and publish are held
        // to the same rules" must hold for the ticker too.
        await assertDraftPublishable(db, item, d.locale, d);
      } catch (err) {
        // Leave as a draft, drop the schedule, and record why so the editor can see it.
        await db.update(contentVersion).set({ publishAt: null }).where(eq(contentVersion.id, d.id));
        await db.insert(auditLog).values({
          action: "content.schedule_failed",
          documentId: d.documentId,
          locale: d.locale,
          detail: { reason: err instanceof Error ? err.message : String(err) },
        });
        failed++;
        continue;
      }
      // `due` is a snapshot: the schedule may have been cancelled (or the draft
      // discarded) since. Promote only if it is STILL a due scheduled draft.
      await withUrlTracking(db, item, () => promoteDraft(db, item, d.locale, d, d.createdBy, { scheduledBy: now }));
      const urlPath = item.kind === "page" ? await computePath(db, d.documentId, d.locale) : null;
      await dispatchWebhooks(db, {
        event: "content.published",
        siteId: item.siteId,
        documentId: d.documentId,
        type: item.type,
        kind: item.kind,
        locale: d.locale,
        name: d.name,
        urlPath,
        at: new Date().toISOString(),
      });
      published++;
    } catch (err) {
      // Leave a trail rather than swallow it (rule #6 spirit) — mirrors the
      // validation branch and the expire loop, so a failed scheduled publish is
      // diagnosable from the audit log (L7).
      await db
        .insert(auditLog)
        .values({ action: "content.schedule_failed", documentId: d.documentId, locale: d.locale, detail: { reason: err instanceof Error ? err.message : String(err) } })
        .catch(() => undefined);
      failed++;
    }
  }

  // --- expire due published rows ---
  const stale = await db
    .select()
    .from(contentVersion)
    .where(
      and(
        eq(contentVersion.isCurrentPublished, true),
        isNotNull(contentVersion.expireAt),
        lte(contentVersion.expireAt, now),
      ),
    );
  for (const s of stale) {
    // Per-row guard (mirrors the promote loop): one bad row must not abort the
    // rest of the tick. Compute the path BEFORE demoting, so a failure can't leave
    // a row demoted-without-its-unpublished-webhook (the next tick won't re-scan a
    // no-longer-published row, so that event would be lost permanently).
    try {
      const item = (
        await db.select().from(contentItem).where(eq(contentItem.documentId, s.documentId)).limit(1)
      )[0];
      const urlPath = item && item.kind === "page" ? await computePath(db, s.documentId, s.locale) : null;
      await db.update(contentVersion).set({ isCurrentPublished: false }).where(eq(contentVersion.id, s.id));
      await dispatchWebhooks(db, {
        event: "content.unpublished",
        siteId: item?.siteId ?? DEFAULT_SITE_ID,
        documentId: s.documentId,
        type: item?.type ?? "",
        kind: item?.kind ?? "",
        locale: s.locale,
        name: s.name,
        urlPath,
        at: new Date().toISOString(),
      });
      expired++;
    } catch (err) {
      // Leave a trail (rule #6 spirit) and keep going; the row stays published and
      // is retried next tick (it wasn't demoted if the failure was before the UPDATE).
      await db
        .insert(auditLog)
        .values({ action: "content.schedule_failed", documentId: s.documentId, locale: s.locale, detail: { reason: err instanceof Error ? err.message : String(err) } })
        .catch(() => undefined);
      failed++;
    }
  }

  return { published, expired, failed };
}

export async function unpublishContent(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  loc: string,
): Promise<ContentDetail> {
  requirePermission(ctx, "content.publish");
  const item = await loadAuthorized(db, ctx, documentId);
  // The path is computed BEFORE demoting — afterwards the page is no longer publicly resolvable.
  const live = await currentPublished(db, documentId, loc);
  const urlPath = live && item.kind === "page" ? await computePath(db, documentId, loc) : null;
  // ponytail: the fresh cv only versions the withdrawn ROW; the LIST ETag (max cv
  // over returned items) stays byte-identical, so a CDN keeps serving the
  // withdrawn item — open, pinned by withdrawal-invalidates-cache.test.ts.
  await withUrlTracking(db, item, async () => {
    const cv = await nextCv(db);
    await db
      .update(contentVersion)
      .set({ isCurrentPublished: false, cv })
      .where(
        and(
          eq(contentVersion.documentId, documentId),
          eq(contentVersion.locale, loc),
          eq(contentVersion.isCurrentPublished, true),
        ),
      );
  });
  if (live) announceContent(db, "content.unpublished", item, loc, live.name, urlPath);
  return getContent(db, ctx, documentId, loc);
}
