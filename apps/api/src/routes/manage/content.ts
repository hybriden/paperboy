import {
  audit,
  createContent,
  deleteVariant,
  discardDraft,
  findReferencingDocuments,
  getContent,
  getTree,
  listBlocks,
  listGlobals,
  listPages,
  markReviewed,
  moveContent,
  publishContent,
  resolveDefaultLocale,
  schedulePublish,
  setBlockFolder,
  setChildSort,
  unpublishContent,
  updateContent,
} from "@paperboy/db";
import {
  BlockSummary,
  ChildSort,
  ContentDetail,
  CreateContentRequest,
  PageSummary,
  SetFolderRequest,
  TreeNode,
  UpdateContentRequest,
} from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";
import { DocParams, LocaleQuery } from "./params.js";

export function registerContentRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------- tree --------------------------------- */
  app.get(
    "/content/tree",
    {
      schema: {
        tags: ["manage"],
        querystring: z.object({ parentId: z.string().optional() }),
        response: { 200: z.array(TreeNode) },
      },
    },
    async (req) => getTree(app.db, accessCtxOf(req), req.query.parentId ?? null),
  );

  /* --------------------------- asset pane: blocks ----------------------- */
  app.get(
    "/blocks",
    { schema: { tags: ["manage"], response: { 200: z.array(BlockSummary) } } },
    async (req) => listBlocks(app.db, accessCtxOf(req)),
  );

  // Globals are config singletons, so they are not in the page tree — without
  // this they were reachable only by searching for a name you already knew.
  app.get(
    "/globals",
    { schema: { tags: ["manage"], response: { 200: z.array(BlockSummary) } } },
    async (req) => listGlobals(app.db, accessCtxOf(req)),
  );

  // "Used on": documents that reference this one (reference field or shared
  // block in a contentArea) — so editors see the blast radius before changing it.
  app.get(
    "/content/:documentId/references",
    {
      schema: {
        tags: ["manage"],
        params: DocParams,
        response: { 200: z.array(z.object({ documentId: z.string(), name: z.string(), type: z.string(), kind: z.string(), fields: z.array(z.string()) })) },
      },
    },
    async (req) => findReferencingDocuments(app.db, accessCtxOf(req), req.params.documentId),
  );

  // Move a shared block into a block folder (null = root/unfiled).
  app.put(
    "/blocks/:documentId/folder",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: SetFolderRequest, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await setBlockFolder(app.db, accessCtxOf(req), req.params.documentId, req.body.folderId);
      return { ok: true };
    },
  );

  /* ---------------------------- create/read ----------------------------- */
  app.post(
    "/content",
    { preHandler: [requireCsrf, requirePermission("content.create")], schema: { tags: ["manage"], body: CreateContentRequest, response: { 200: ContentDetail } } },
    async (req) => {
      // Initial data and slug are written by createContent itself, in the same
      // transaction as the shell — never as a second update that could leave an
      // orphan shell behind a 422.
      const created = await createContent(app.db, accessCtxOf(req), req.body);
      const withData = Boolean(req.body.data) || req.body.slug !== undefined;
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.create", documentId: created.documentId, locale: created.locale, ip: req.ip, detail: withData ? { withData } : undefined });
      return created;
    },
  );

  app.get(
    "/content/:documentId",
    { schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      return getContent(app.db, accessCtxOf(req), req.params.documentId, locale);
    },
  );

  /* ------------------------------- update ------------------------------- */
  app.put(
    "/content/:documentId",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, body: UpdateContentRequest, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const updated = await updateContent(app.db, accessCtxOf(req), req.params.documentId, locale, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.update", documentId: req.params.documentId, locale, ip: req.ip });
      return updated;
    },
  );

  /* ---------------------------- transitions ----------------------------- */
  app.post(
    "/content/:documentId/publish",
    { preHandler: [requireCsrf, requirePermission("content.publish")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await publishContent(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.publish", documentId: req.params.documentId, locale, ip: req.ip });
      return r;
    },
  );
  // Scheduled publish: future go-live (publishAt) and/or expiry (expireAt). A
  // null publishAt only (re)sets/clears expiry and cancels a pending schedule.
  app.post(
    "/content/:documentId/schedule",
    {
      preHandler: [requireCsrf, requirePermission("content.publish")],
      schema: {
        tags: ["manage"],
        params: DocParams,
        querystring: LocaleQuery,
        body: z.object({ publishAt: z.iso.datetime().nullable(), expireAt: z.iso.datetime().nullable() }),
        response: { 200: ContentDetail },
      },
    },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await schedulePublish(app.db, accessCtxOf(req), req.params.documentId, locale, {
        publishAt: req.body.publishAt ? new Date(req.body.publishAt) : null,
        expireAt: req.body.expireAt ? new Date(req.body.expireAt) : null,
      });
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "content.schedule",
        documentId: req.params.documentId,
        locale,
        ip: req.ip,
        detail: { publishAt: req.body.publishAt, expireAt: req.body.expireAt },
      });
      // If it published immediately, schedulePublish fired the webhook itself.
      return r;
    },
  );
  app.post(
    "/content/:documentId/unpublish",
    { preHandler: [requireCsrf, requirePermission("content.publish")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await unpublishContent(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.unpublish", documentId: req.params.documentId, locale, ip: req.ip });
      return r;
    },
  );
  // Human approval of an agent-written draft (clears the needs-review flag).
  app.post(
    "/content/:documentId/review",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: ContentDetail } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await markReviewed(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.review", documentId: req.params.documentId, locale, ip: req.ip });
      return r;
    },
  );
  app.post(
    "/content/:documentId/discard-draft",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      await discardDraft(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.discard_draft", documentId: req.params.documentId, locale, ip: req.ip });
      return { ok: true };
    },
  );
  // Delete ONE language variant of a document (every version in that locale).
  // Distinct from discard-draft (keeps published) and trash (whole document);
  // refuses the document's only remaining locale. Used to re-translate a variant.
  app.delete(
    "/content/:documentId/variant",
    { preHandler: [requireCsrf, requirePermission("content.delete")], schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: z.object({ ok: z.boolean(), deleted: z.number() }) } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const r = await deleteVariant(app.db, accessCtxOf(req), req.params.documentId, locale);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.delete_variant", documentId: req.params.documentId, locale, ip: req.ip });
      return r;
    },
  );

  /* -------------------------------- move -------------------------------- */
  app.post(
    "/content/:documentId/move",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: z.object({ parentId: z.string().nullable().optional(), beforeId: z.string().nullable().optional(), afterId: z.string().nullable().optional() }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await moveContent(app.db, accessCtxOf(req), req.params.documentId, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.move", documentId: req.params.documentId, ip: req.ip, detail: { parentId: req.body.parentId } });
      return { ok: true };
    },
  );

  // Container child ordering: how a page's children are listed in the tree and
  // (by default) in delivery. "manual" restores the drag-and-drop tree order.
  app.post(
    "/content/:documentId/child-sort",
    { preHandler: [requireCsrf, requirePermission("content.update")], schema: { tags: ["manage"], params: DocParams, body: z.object({ childSort: ChildSort }), response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await setChildSort(app.db, accessCtxOf(req), req.params.documentId, req.body.childSort);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "content.child_sort", documentId: req.params.documentId, ip: req.ip, detail: { childSort: req.body.childSort } });
      return { ok: true };
    },
  );

  /* --------------------------- pages (move picker) ---------------------- */
  app.get(
    "/pages",
    { schema: { tags: ["manage"], response: { 200: z.array(PageSummary) } } },
    async (req) => listPages(app.db, accessCtxOf(req)),
  );
}
