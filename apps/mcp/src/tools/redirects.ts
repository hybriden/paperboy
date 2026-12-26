import {
  createRedirect,
  deleteRedirects,
  listNotFound,
  listRedirects,
  testRedirect,
  updateRedirect,
} from "@paperboy/db";
import { z } from "zod";
import { ctx, db, mcpAudit } from "../session.js";
import { tool } from "../registry.js";

const REDIRECT_STATUS_ARG = z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308), z.literal(410)]).describe("301 permanent (default), 302/307 temporary, 308 permanent, 410 gone (no target).");
const REDIRECT_SOURCE_ARG = z.string().describe("Old path ('/old-page'), prefix ('/blog/*') or full URL on the old site.");
const REDIRECT_TARGET_ARG = z.string().nullable().optional().describe("Destination path or https:// URL. Use this OR targetDocumentId.");
const REDIRECT_TARGET_DOC_ARG = z.string().nullable().optional().describe("documentId of the destination page; the rule follows it if it moves. Use this OR target.");
const REDIRECT_TARGET_LOCALE_ARG = z.string().nullable().optional().describe("Locale of targetDocumentId to send visitors to. Omit for the site default.");
const REDIRECT_KEEP_QUERY_ARG = z.boolean().optional().describe("Carry the request's query string over to the target.");
const REDIRECT_NOTE_ARG = z.string().nullable().optional().describe("Free-text note for editors, e.g. 'old WordPress URL'.");

export function registerRedirectTools(): void {
  /* ------------------------------- redirects ------------------------------ */
  tool(
    "list_redirects", "content.read",
    "List this site's redirect rules, most recently changed first and all at once (no paging), each with its target's live URL, hit count and problems (target-missing, target-unpublished, shadowed, chain, loop). Rules apply on the frontend ONLY where no published page answers the path. Pass targetDocumentId to see which old URLs point at one page. To check how one URL resolves use test_redirect; for old URLs that still 404, list_not_found.",
    { targetDocumentId: z.string().optional().describe("Only rules pointing at this page (documentId). Omit for all rules.") },
    ({ targetDocumentId }) => listRedirects(db, ctx(), { targetDocumentId }),
  );
  tool(
    "create_redirect", "content.publish",
    "Create a redirect rule. source: a path (\"/old-page\"), a prefix (\"/blog/*\" — the rest of the path is carried over) or a full URL on the old site (reduced to its path). Target: EITHER targetDocumentId (+ optional targetLocale) to follow a page wherever it moves, OR target = a path or https:// URL — a path that names a published page is stored as that page. status: 301 (default, permanent — passes link equity), 302/307 temporary, 308 permanent, 410 gone (no target). A target that is itself redirected is collapsed to the final destination; loops and a second rule for the same source are refused. Live from the frontend's next manifest fetch. Returns {redirect, collapsed, repointed}: the stored rule, whether its target was collapsed, and how many existing rules were re-pointed at it. Publishing a new slug or moving a page creates 301s automatically — check list_redirects before adding one by hand.",
    { source: REDIRECT_SOURCE_ARG, target: REDIRECT_TARGET_ARG, targetDocumentId: REDIRECT_TARGET_DOC_ARG, targetLocale: REDIRECT_TARGET_LOCALE_ARG, status: REDIRECT_STATUS_ARG.optional(), keepQuery: REDIRECT_KEEP_QUERY_ARG, note: REDIRECT_NOTE_ARG },
    async (a) => { const r = await createRedirect(db, ctx(), a); await mcpAudit("redirect.create", null, null, { id: r.redirect.id, source: r.redirect.source }); return r; },
  );
  tool(
    "update_redirect", "content.publish",
    "Change an existing redirect rule by id (from list_redirects): a new target, status, source, keepQuery or note. Same fields and rules as create_redirect (collapsing, loop refusal); omitted fields are unchanged, and an unknown id is refused. Requires content.publish. Returns the same {redirect, collapsed, repointed} as create_redirect. To remove a rule use delete_redirect.",
    { id: z.number().int().describe("The rule's id from list_redirects."), source: REDIRECT_SOURCE_ARG.optional(), target: REDIRECT_TARGET_ARG, targetDocumentId: REDIRECT_TARGET_DOC_ARG, targetLocale: REDIRECT_TARGET_LOCALE_ARG, status: REDIRECT_STATUS_ARG.optional(), keepQuery: REDIRECT_KEEP_QUERY_ARG, note: REDIRECT_NOTE_ARG },
    async ({ id, ...patch }) => { const r = await updateRedirect(db, ctx(), id, patch); await mcpAudit("redirect.update", null, null, { id }); return r; },
  );
  tool("delete_redirect", "content.publish", "Permanently delete one redirect rule, or several at once, by id (requires content.publish). Irreversible. The old URLs then answer 404 (or reach a page now published there) — check list_not_found afterwards. To point a rule somewhere else instead, use update_redirect. Returns {deleted: <count>}; ids that don't exist are not counted.", { ids: z.array(z.number().int()).min(1).describe("Rule ids from list_redirects.") },
    async ({ ids }) => { const deleted = await deleteRedirects(db, ctx(), ids); await mcpAudit("redirect.delete", null, null, { ids, deleted }); return { deleted }; });
  tool(
    "test_redirect", "content.read",
    "Follow a URL the way a visitor would: a published page answers first, then the rules, hop by hop. Returns each step (page, redirect, gone, external, not-found, loop) and the hop count, without changing anything. Use it to verify a migration — every old URL should end on a page in one hop — or after create_redirect/update_redirect. For all rules at once use list_redirects.",
    { url: z.string().describe("A path ('/old-page?x=1') or full URL on this site.") },
    ({ url }) => testRedirect(db, ctx(), url),
  );
  tool(
    "list_not_found", "content.read",
    "List URL paths visitors hit that answered 404 on the website, as reported by the frontend: path (no query string), hits, firstSeen, lastSeen, and coveredBy — the id of a redirect rule that now answers it, or null. Most hits first, up to 2000. Use it after a migration or slug change: create_redirect for uncovered paths with real traffic, then test_redirect to verify. No visitor data is stored, and entries older than 90 days are dropped.",
    {},
    () => listNotFound(db, ctx()),
  );
}
