import {
  cloneContent,
  copyVariant,
  createContent,
  discardDraft,
  getContent,
  getTree,
  listBlocks,
  listGlobals,
  listPages,
  listTrash,
  listVersions,
  moveContent,
  publishContent,
  resolveDefaultLocale,
  restoreContent,
  restoreVersion,
  schedulePublish,
  softDelete,
  unpublishContent,
  updateContent,
} from "@paperboy/db";
import { z } from "zod";
import { ctx, db, locFor, mcpAudit } from "../session.js";
import { tool } from "../registry.js";
import { docId, isoInstant, loc } from "../args.js";

export function registerContentTools(): void {
  /* ------------------------------- content ------------------------------- */
  tool(
    "list_tree", "content.read",
    "List ONE level of the page tree: the direct children of parentId, or the top-level pages when it is omitted, in the order the container sorts them, the whole level in one call. Returns an array of nodes, each with documentId, type, name, per-locale status and hasChildren — call list_tree again with a node's documentId to go deeper. Trashed pages are left out, and a page without children (or a parentId that matches nothing) gives [] rather than an error, so check hasChildren first. Use it to find the parentId for create_content/move_content. For every page at once use list_content {kind:'page'}; shared blocks and globals are not in the tree (list_content with kind block or global).",
    { parentId: z.string().optional().describe("documentId of the page whose children to list. Omit for the top level.") },
    ({ parentId }) => getTree(db, ctx(), parentId ?? null));
  tool(
    "get_content", "content.read",
    "Read one content item for editing: its working version (the draft if one exists, else the published version) in one locale, with name, slug, status, revision and the full `data` field map. Read this before update_content so you merge into current values, and pass its `revision` when replacing with merge:false. `data` maps each field name to its value in the shape list_content_types reports (valueFormat). An unknown documentId, or one from another site, is refused as not found (pass `site` for another site); omit locale for the item's own language. This is the editing view; for the public view (published only, private fields removed) use delivery_get, in the delivery toolset.",
    { documentId: docId, locale: loc },
    async ({ documentId, locale }) => getContent(db, ctx(), documentId, await locFor(documentId, locale)));
  tool(
    "create_content", "content.create",
    [
      "Create a new content item (page, block or global) as an unpublished draft, filled in ONE call:",
      "pass its fields in `data` (shapes from list_content_types {name}). Without `data` you get an",
      "empty shell that stays blank until update_content/set_field fills it.",
      "A page's position decides its URL and the template that renders it, so find the right",
      "parentId with list_tree (blog posts go under their blog page); omit it only for top-level",
      "sections. Under a list page, omit `type` to inherit the type it lists — a mismatch is refused,",
      "since the item would never appear on that list.",
      "Returns the new item in the get_content shape (documentId, locale, revision, data…), plus a",
      "`hint` when it still needs filling or placing. Then publish_content. To copy an existing item",
      "instead, use duplicate_content.",
    ].join(" "),
    {
      type: z.string().optional().describe("Content type name. Under a list-page parent, OMIT to inherit the type that page lists; a mismatch is refused unless allowTypeMismatch."),
      parentId: z.string().nullable().optional().describe("documentId of the parent page. Required in practice for pages — find it with `list_tree`. Omit only for top-level pages."),
      locale: z.string().optional().describe("The LANGUAGE BRANCH for this content — MATCH the language you are writing (Norwegian content → 'nb', English → 'en'). list_sites reports the site's branches (`locales`). Defaults to the site default locale, which is usually English."),
      name: z.string().describe("Display name of the item (also the source of a page's auto slug), e.g. 'Summer sale 2026'."),
      data: z.record(z.string(), z.unknown()).optional().describe("Initial field values (field name → value), same shapes as update_content. Provide this to create a FILLED draft in one call. Call list_content_types {name} first for the field names/shapes."),
      slug: z.string().optional().describe("URL slug for a page. Omit to auto-derive from the name."),
      allowTypeMismatch: z.boolean().optional().describe("Set true ONLY for a deliberate sub-page whose type differs from the parent list page's listedType"),
      allowLanguageMismatch: z.boolean().optional().describe("Set true ONLY to deliberately create text whose language differs from the locale branch (the guard otherwise refuses, so e.g. Norwegian text can't silently land on the 'en' branch)"),
    },
    async ({ type, parentId, locale, name, data, slug, allowTypeMismatch, allowLanguageMismatch }) => {
      // Initial data takes the same coerce/validate verdict as update_content
      // (rule #3), inside createContent's own transaction — a body the caller sent
      // is never dropped (rule #1) and a refused one leaves no shell behind.
      const hasData = Boolean(data && Object.keys(data).length > 0);
      const created = await createContent(db, ctx(), {
        type,
        parentId: parentId ?? null,
        locale: locale ?? (await resolveDefaultLocale(db, ctx().siteId)),
        name,
        allowTypeMismatch,
        allowLanguageMismatch,
        data: hasData ? data : undefined,
        slug,
      });
      await mcpAudit("content.create", created.documentId, created.locale, hasData || slug !== undefined ? { withData: true } : undefined);
      // In-band nudges the agent reads from the result (the create still
      // succeeds — these situations are legal, but each is a real incident):
      //  - FILL: only when no data was provided — the draft is blank and must be
      //    filled with update_content (Harmonix shipped an empty post this way).
      //  - PLACE: a page at root usually means a forgotten parentId — a blog post
      //    at root renders with a generic template and looks empty when published.
      const hints: string[] = [];
      if (!hasData) {
        hints.push(
          `NEXT: this draft has NO content yet — call update_content {documentId:"${created.documentId}", data:{…}} ` +
            "(or set_field) to write the body and other fields now, then publish_content. Until then the page is blank.",
        );
      }
      if (created.kind === "page" && !parentId) {
        hints.push(
          "PLACEMENT: created at the TOP LEVEL — if it belongs under another page (e.g. a blog post under the blog/list page), " +
            "call `list_tree` to find the parent and move_content {documentId, parentId} BEFORE publishing; its URL and template depend on its position.",
        );
      }
      return hints.length ? { ...created, hint: hints.join(" ") } : created;
    });
  tool(
    "update_content", "content.update",
    [
      "Save fields into a content item's working draft; nothing goes live until publish_content.",
      "Each value's shape follows its field type (list_content_types {name} gives valueFormat):",
      "text/markdown → string; richtext → TipTap doc {type:'doc',content:[…]}; contentArea → array",
      "of block instances; reference → {documentId}; image → asset documentId.",
      "`data` is MERGED over the draft by default, so omitted fields are kept; merge:false replaces",
      "the whole map (send every required field, and the get_content `revision` so a concurrent",
      "human edit is refused with 409 instead of overwritten).",
      "For one LONG text/markdown value use set_field: nested long strings can be mangled in transit.",
      "A value of the wrong shape is refused with the field, the expected shape and an example; text",
      "in another language than the branch is refused unless allowLanguageMismatch. An agent's edit",
      "marks the draft for review and cancels a pending scheduled publish of it.",
      "Returns the saved draft in the get_content shape, with its new revision.",
    ].join(" "),
    { documentId: docId, locale: loc, name: z.string().optional().describe("New display name. Omit to keep it."), slug: z.string().nullable().optional().describe("New URL slug for a page; publishing it adds a 301 from the old URL automatically. Omit to keep it."), displayInNav: z.boolean().optional().describe("Whether the page appears in the site navigation. Omit to keep it."), data: z.record(z.string(), z.unknown()).describe("Field name → value, shaped per the valueFormat list_content_types {name} reports. Pass {} to change only name/slug/displayInNav."), merge: z.boolean().optional().describe("Default true: shallow-merge data over the current draft. false = replace the whole field map"), revision: z.number().int().nonnegative().optional().describe("Optimistic concurrency: the `revision` from get_content. If a human (or another agent) has changed the draft since, the write is refused instead of overwriting their work. Recommended whenever merge:false"), allowLanguageMismatch: z.boolean().optional().describe("Set true ONLY to deliberately write text whose language differs from the locale branch (the guard otherwise refuses, so e.g. Norwegian text can't silently land on the 'en' branch)") },
    // merge defaults to TRUE here (agent-facing surface): a full replace that
    // silently drops required fields like `intro` passes the relaxed draft
    // validation but bricks every subsequent publish — the worst failure mode
    // an agent can hit. Replace semantics stay available via merge:false.
    async ({ documentId, locale, name, slug, displayInNav, data, merge, revision, allowLanguageMismatch }) => {
      const l = await locFor(documentId, locale);
      const updated = await updateContent(db, ctx(), documentId, l, { name, slug, displayInNav, data, merge: merge ?? true, revision, allowLanguageMismatch });
      await mcpAudit("content.update", documentId, l);
      return updated;
    });
  tool(
    "set_field", "content.update",
    [
      "Write ONE field of an item's draft as a plain string; the other fields are kept. It is the",
      "safest way to send long text or Markdown, because a flat string survives client",
      "serialization that can mangle long strings nested in update_content's `data`.",
      "`field` is a text, markdown, select, datetime or image field from list_content_types {name}",
      "(an image takes an asset documentId), or `name` for the item's display name; `value` is the",
      "field's whole new value. For richtext, contentArea or reference fields, or several fields at",
      "once, use update_content. A value the field can't take is refused with the expected shape and",
      "an example; text in another language than the locale branch is refused unless",
      "allowLanguageMismatch. Like any agent edit, it cancels a pending scheduled publish.",
      "Returns the saved draft in the get_content shape; publish_content separately.",
    ].join(" "),
    { documentId: docId, locale: loc, field: z.string().describe("Field name from the content type (or 'name')"), value: z.string().describe("The plain string value"), allowLanguageMismatch: z.boolean().optional().describe("Set true ONLY to deliberately write text whose language differs from the locale branch (the guard otherwise refuses, so e.g. Norwegian text can't silently land on the 'en' branch)") },
    async ({ documentId, locale, field, value, allowLanguageMismatch }) => {
      const l = await locFor(documentId, locale);
      const updated =
        field === "name"
          ? await updateContent(db, ctx(), documentId, l, { name: value, data: {}, merge: true, allowLanguageMismatch })
          : await updateContent(db, ctx(), documentId, l, { data: { [field]: value }, merge: true, allowLanguageMismatch });
      await mcpAudit("content.update", documentId, l, { field });
      return updated;
    });
  tool(
    "publish_content", "content.publish",
    [
      "Make a content item's working draft live in one locale (a LANGUAGE BRANCH: Norwegian",
      "text published into 'en' lands on the English site, so a clear mismatch is refused).",
      "A future publishAt SCHEDULES it instead: it stays invisible until then; call again with a",
      "new publishAt to reschedule, or without one to go live now. expireAt unpublishes it",
      "automatically later. Never fake a schedule with a date field — that publishes now.",
      "A changed slug or position gets a 301 from the old URL. Fires content.published.",
      "Refused when there is nothing new to publish, when required fields are empty (the error",
      "names them), or, if the site requires human review of agent drafts, until an editor approves",
      "it. Returns the item in the get_content shape with its new status.",
      "To take it down use unpublish_content; to drop unpublished edits, discard_draft.",
    ].join(" "),
    {
      documentId: docId,
      locale: loc,
      allowLanguageMismatch: z.boolean().optional().describe("Set true ONLY when publishing content whose language deliberately differs from the locale branch"),
      publishAt: isoInstant("publishAt").optional().describe('Future go-live time (ISO 8601, e.g. "2026-09-01T09:00:00Z"). Omit to publish immediately.'),
      expireAt: isoInstant("expireAt").optional().describe("When to unpublish automatically (ISO 8601). Must be after publishAt."),
    },
    async ({ documentId, locale, allowLanguageMismatch, publishAt, expireAt }) => {
      const l = await locFor(documentId, locale);
      if (publishAt || expireAt) {
        // Same chokepoint as the manage /schedule route. expireAt alone means
        // "publish now, expire then" — schedulePublish treats a now/past publishAt
        // as an immediate publish carrying the expiry.
        const scheduled = await schedulePublish(db, ctx(), documentId, l, {
          allowLanguageMismatch,
          publishAt: publishAt ? new Date(publishAt) : new Date(),
          expireAt: expireAt ? new Date(expireAt) : null,
        });
        await mcpAudit("content.schedule", documentId, l, { publishAt: publishAt ?? null, expireAt: expireAt ?? null });
        return scheduled;
      }
      const published = await publishContent(db, ctx(), documentId, l, { allowLanguageMismatch });
      await mcpAudit("content.publish", documentId, l);
      return published;
    });
  tool(
    "copy_variant", "content.update",
    [
      "Copy a document's working version (name, slug and EVERY field) from one locale",
      "to another, server-side and atomically. USE THIS to move content that landed in",
      "the wrong language branch — re-typing it field by field loses fields.",
      "It REPLACES the target locale's draft (its unpublished edits are lost; its published",
      "version stays live until you publish_content the copy). The text is copied as-is: to",
      "translate it afterwards, run assist_writing {task:'translate'} and save with set_field.",
      "Returns the target locale's new draft in the get_content shape. To copy into a NEW",
      "item instead, use duplicate_content.",
    ].join(" "),
    { documentId: docId, fromLocale: z.string().describe("Locale to copy FROM, e.g. 'en' (list_sites → locales)."), toLocale: z.string().describe("Locale to copy TO; must differ from fromLocale.") },
    async ({ documentId, fromLocale, toLocale }) => {
      const copied = await copyVariant(db, ctx(), documentId, fromLocale, toLocale);
      await mcpAudit("content.copy_variant", documentId, toLocale, { fromLocale });
      return copied;
    });
  tool(
    "unpublish_content", "content.publish",
    "Take a content item off the live site in one locale: delivery stops serving it there (its URL starts answering 404) and content areas that reference it drop it. Fires the content.unpublished webhook. The content and its version history are kept, so publish_content brings it back. Name the item by documentId and the branch by locale (omit it for the item's own language); other locales are unaffected. Returns the item in the get_content shape, now unpublished in that locale. To remove the item entirely use trash_content.",
    { documentId: docId, locale: loc },
    async ({ documentId, locale }) => {
      const l = await locFor(documentId, locale);
      const result = await unpublishContent(db, ctx(), documentId, l);
      await mcpAudit("content.unpublish", documentId, l);
      return result;
    });
  tool(
    "discard_draft", "content.update",
    "Throw away the unpublished draft changes of one item (documentId) in one locale (omitted: the item's own language), so the working version falls back to the published one. The live site is unchanged; the discarded draft cannot be recovered. Refused for content that was never published (there is nothing to fall back to) — use trash_content to remove that instead. To roll back to an older version rather than the live one, use restore_version. Returns {ok:true}.",
    { documentId: docId, locale: loc },
    async ({ documentId, locale }) => { const l = await locFor(documentId, locale); await discardDraft(db, ctx(), documentId, l); await mcpAudit("content.discard_draft", documentId, l); return { ok: true }; });
  tool(
    "move_content", "content.update",
    "Move a page in the page tree: parentId re-parents it (its URL path follows its new position, and the old URL gets a 301 automatically), beforeId/afterId place it among its siblings. Its whole subtree moves with it. Refused when the new parent is the page itself, is not a page, or lies outside your sections. Sibling order only sticks under a parent with a manual child sort; a computed sort (name, date…) re-orders it. Returns {ok:true}. To change only the URL's last segment, set a new slug with update_content instead; blocks and globals are not in the tree.",
    {
      documentId: docId,
      parentId: z.string().nullable().optional().describe("documentId of the new parent page; null moves it to the top level. Omit to keep the current parent."),
      beforeId: z.string().nullable().optional().describe("Place it directly before this sibling (documentId)."),
      afterId: z.string().nullable().optional().describe("Place it directly after this sibling (documentId)."),
    },
    async ({ documentId, parentId, beforeId, afterId }) => { await moveContent(db, ctx(), documentId, { parentId, beforeId, afterId }); await mcpAudit("content.move", documentId); return { ok: true }; });
  tool(
    "duplicate_content", "content.create",
    "Copy a content item into a NEW unpublished document beside the original (same parent), named \"<name> (copy)\", with every field of each locale's working version. A copied page gets a fresh slug, so it never collides with the original's URL. Children are not copied. locale only picks which language of the copy comes back. Returns the new item in the get_content shape; edit it, then publish_content. To copy one language into another locale of the SAME item use copy_variant; to start from nothing use create_content.",
    { documentId: docId, locale: z.string().optional().describe("Which locale of the copy to return in the result. Every locale is copied regardless. Omit for the document's own locale.") },
    async ({ documentId, locale }) => {
      const copy = await cloneContent(db, ctx(), documentId, await locFor(documentId, locale));
      await mcpAudit("content.duplicate", copy.documentId, copy.locale, { source: documentId });
      return copy;
    });
  tool(
    "trash_content", "content.delete",
    "Move a content item (by documentId) AND its whole page subtree to the trash: every locale is unpublished at once and disappears from delivery, so there is no locale to pass. Recoverable — restore_content brings it back (as drafts; publish again explicitly). An unknown documentId is refused as not found. Returns {trashed: <number of items>}. To only take it off the live site, use unpublish_content instead.",
    { documentId: docId },
    async ({ documentId }) => { const r = await softDelete(db, ctx(), documentId); await mcpAudit("content.trash", documentId); return r; });
  tool(
    "restore_content", "content.delete",
    "Bring a trashed item back to its old place in the tree, together with the descendants that were trashed with it. Restored content is NOT republished — call publish_content for each locale that should go live. Refused if its parent is still in the trash (restore that first) or a live sibling took its URL meanwhile. There is no locale to pass: every language comes back. Returns {restored: <count>}. Find trashed ids with list_content {kind:'trash'}. To roll back an item that is not trashed, use restore_version instead.",
    { documentId: docId },
    async ({ documentId }) => { const r = await restoreContent(db, ctx(), documentId); await mcpAudit("content.restore", documentId); return r; });
  tool(
    "list_versions", "content.read",
    "List a content item's version history in one locale, newest first and complete (no paging); locale picks the language branch (omitted: the item's own). Each version's id, versionNumber, status, whether it is the live one, name, and who created it when. An unknown documentId is refused as not found. Use it to find what to roll back to — pass a version's `id` (not its versionNumber) to restore_version. For the current draft itself, use get_content.",
    { documentId: docId, locale: loc },
    async ({ documentId, locale }) => listVersions(db, ctx(), documentId, await locFor(documentId, locale)));
  tool(
    "restore_version", "content.update",
    "Roll back an item to an older version: copy that version's name, slug and fields into the working draft of one locale. versionId is the version's `id` from list_versions of the SAME locale, not its versionNumber. It REPLACES the current draft of that locale, so unpublished edits there are lost; published versions stay in the history (a rollback can itself be rolled back), and nothing goes live until you publish_content. Returns the new draft in the get_content shape. To bring back a TRASHED item use restore_content; to simply drop unpublished edits use discard_draft.",
    { documentId: docId, locale: loc, versionId: z.number().describe("The version's `id` from list_versions (not its versionNumber).") },
    async ({ documentId, locale, versionId }) => {
      const l = await locFor(documentId, locale);
      const restored = await restoreVersion(db, ctx(), documentId, l, versionId);
      await mcpAudit("content.version_restore", documentId, l, { versionId });
      return restored;
    });
  tool(
    "list_content", "content.read",
    "List EVERY item of one kind in this site that you can see, as one flat array (documentId, name, type, per-locale status, plus parentId for pages and folderId for blocks) — no tree walking needed. " +
      "kind 'page': pages, to find one by name or pick a parent/reference target (list_tree shows one level in display order). " +
      "kind 'block': SHARED blocks — reusable block documents (banners, forms, CTAs…) that pages place by reference, so one edit updates every page using them; inline blocks live inside a page's data and are not listed. " +
      "kind 'global': singletons (header, footer, site settings…), which are neither in the page tree nor blocks, so this is the only way to enumerate them. " +
      "kind 'trash': items removed with trash_content (any kind), newest first, with deletedAt; nothing is purged automatically, and restore_content brings one back. " +
      "Everything comes back in one call (no paging). Edit any of them with get_content/update_content on its documentId.",
    { kind: z.enum(["page", "block", "global", "trash"]).describe("Which kind of content to list: page, block, global, or trash (what trash_content removed).") },
    ({ kind }): Promise<unknown> => {
      switch (kind) {
        case "page":
          return listPages(db, ctx());
        case "block":
          return listBlocks(db, ctx());
        case "global":
          return listGlobals(db, ctx());
        case "trash":
          return listTrash(db, ctx());
      }
    });
}
