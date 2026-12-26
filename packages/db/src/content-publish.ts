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
    throw Errors.validation(
      formatValidation(parsed.error) +
        " — the DRAFT is missing/has invalid fields (drafts save with relaxed validation; publish is strict)." +
        " Fix it with update_content using merge:true and ONLY the offending fields, then publish again.",
      failedFields(parsed.error),
    );
  }
  await assertAllowedTypes(db, type, draft.data, item.siteId, reg);
  if (/^Untitled( \(copy\))?$/.test(draft.name)) {
    throw Errors.validation(
      `This ${loc} version is still named "${draft.name}" — the auto-placeholder, not a real name. ` +
        `Set the real name first via update_content {documentId, locale: "${loc}", name: "<the title>"} ` +
        `(or set_field {field: "name"}), then publish again.`,
    );
  }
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
  // Why: An early check without the lock, so a scheduled publish fails now and not at go-live; promoteDraft checks again under the lock.
  if (item.kind === "page" && draft.slug) {
    await assertSlugUnique(db, item.documentId, item.parentId, loc, draft.slug);
  }
}

class PromotionSkipped extends Error {}

async function promoteDraft(
  db: Database,
  item: Pick<typeof contentItem.$inferSelect, "documentId" | "kind" | "siteId" | "parentId">,
  loc: string,
  // Why: A save that lands after the checks would go live unchecked and unreviewed, so only the checked revision is promoted.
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
      const cv = await nextCv(tx);
      const now = new Date();
      const [earlier] = await tx
        .select({ at: contentVersion.firstPublishedAt })
        .from(contentVersion)
        .where(and(eq(contentVersion.documentId, documentId), eq(contentVersion.locale, loc), isNotNull(contentVersion.firstPublishedAt)))
        .orderBy(asc(contentVersion.firstPublishedAt))
        .limit(1);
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
      // Why: An expiry already past is cleared, or the row goes live hidden and the next tick unpublishes it again.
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
      // Why: Throwing rolls the demotion back, so the live version stays live.
      if (promoted.length === 0) throw new PromotionSkipped();
    });
  } catch (err) {
    if (err instanceof PromotionSkipped) {
      throw Errors.conflict("This draft changed while it was being published (saved again, discarded or unscheduled), so nothing was published — re-read it and publish again.");
    }
    if (isUniqueViolation(err)) {
      throw Errors.conflict("This content was just published by a concurrent operation — re-read it and retry.");
    }
    throw err;
  }
}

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
  if ((ctx.via === "mcp" || ctx.via === "agent") && !opts?.allowLanguageMismatch) {
    await assertLanguageMatchesBranch(db, item, loc, draft);
  }
  await withUrlTracking(db, item, () => promoteDraft(db, item, loc, draft, ctx.userId));
  const published = await getContent(db, ctx, documentId, loc);
  announceContent(db, "content.published", item, loc, published.name, published.urlPath);
  return published;
}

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

  if (opts.publishAt && opts.publishAt > now) {
    if (!draft) throw Errors.conflict("Nothing to schedule (no draft changes)");
    await assertSchedulerMayPublish(db, ctx, item, loc, draft, opts.allowLanguageMismatch);
    await db
      .update(contentVersion)
      .set({ publishAt: opts.publishAt, expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, draft.id));
    return getContent(db, ctx, documentId, loc);
  }

  if (opts.publishAt) {
    if (!draft) throw Errors.conflict("Nothing to publish (no draft changes)");
    await assertSchedulerMayPublish(db, ctx, item, loc, draft, opts.allowLanguageMismatch);
    await db
      .update(contentVersion)
      .set({ publishAt: null, expireAt: opts.expireAt ?? null })
      .where(eq(contentVersion.id, draft.id));
    await withUrlTracking(db, item, () => promoteDraft(db, item, loc, draft, ctx.userId));
    announceContent(db, "content.published", item, loc, draft.name, item.kind === "page" ? await computePath(db, documentId, loc) : null);
    return getContent(db, ctx, documentId, loc);
  }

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
    markDeliveryChanged(db);
  }
  if (!draft && !published) throw Errors.conflict("Nothing to schedule");
  return getContent(db, ctx, documentId, loc);
}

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

export async function runScheduledPublish(
  db: Database,
  now: Date = new Date(),
): Promise<{ published: number; expired: number; failed: number }> {
  let published = 0;
  let expired = 0;
  let failed = 0;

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
        await db.update(contentVersion).set({ publishAt: null }).where(eq(contentVersion.id, d.id));
        continue;
      }
      try {
        await assertDraftPublishable(db, item, d.locale, d);
      } catch (err) {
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
      // Why: `due` is a snapshot: the schedule may have been cancelled since, so only a draft that is still due is promoted.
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
      await db
        .insert(auditLog)
        .values({ action: "content.schedule_failed", documentId: d.documentId, locale: d.locale, detail: { reason: err instanceof Error ? err.message : String(err) } })
        .catch(() => undefined);
      failed++;
    }
  }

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
    // Why: The path is read before demoting: if it failed after, the next tick would skip the row and its webhook would be lost.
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
  const live = await currentPublished(db, documentId, loc);
  const urlPath = live && item.kind === "page" ? await computePath(db, documentId, loc) : null;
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
