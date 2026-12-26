import { getSiteConfig, listLocales, setStartPage } from "@paperboy/db";
import { z } from "zod";
import { ctx, db, mcpAudit, reachableSites, tokenSite } from "../session.js";
import { tool } from "../registry.js";

export function registerSiteTools(): void {
  /* --------------------------------- site -------------------------------- */
  tool(
    "list_sites", "content.read",
    "Report where this server acts and in which languages. Returns: sites (every site you can reach: id, slug, name), activeSiteId, tokenScopedTo (the one site your token is limited to, or null), activeSite (startPageId — the page served at /, or null — and previewBaseUrl, where the admin previews a page as {previewBaseUrl}/{locale}{urlPath}), and locales (enabled language branches in order: code, displayName, isDefault, fallback). " +
      "It lists no content (use list_tree or list_content for that). Use it to pick the `locale` matching the language you write, so text lands in the right branch, and a slug to pass as `site` to other tools (pass `site` here too to see that site's setup). Content in another site is invisible to every tool, so an empty tree or search usually means the wrong site, not missing content.",
    {},
    async () => {
      const { startPageId, previewBaseUrl } = await getSiteConfig(db, ctx());
      return {
        activeSiteId: ctx().siteId,
        tokenScopedTo: tokenSite(),
        activeSite: { startPageId, previewBaseUrl },
        sites: (await reachableSites()).map((x) => ({ id: x.id, slug: x.slug, name: x.name })),
        locales: (await listLocales(db)).map((l) => ({ code: l.code, displayName: l.displayName, isDefault: l.isDefault, fallback: l.fallbackLocaleCode })),
      };
    },
  );
  tool("set_start_page", "content.publish", "Choose which page this site serves at / (the home page), or clear it with null. Only a page in this site can be chosen (anything else is refused). Takes effect immediately on the live site, in every locale the page is published in (visitors only ever get a published version, so publish it first). The current start page is list_sites' activeSite.startPageId. Returns {ok:true}.", { documentId: z.string().nullable().describe("documentId of a page in this site, or null to clear.") },
    async ({ documentId }) => { await setStartPage(db, ctx(), documentId); await mcpAudit("site.start_page", documentId); return { ok: true }; });
}
