import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { errorMessage } from "./errors.js";

/**
 * What a session LISTS. The default is `content`: what an agent writing pages
 * needs. The rest is opt-in, per server (PAPERBOY_TOOLSETS) or per HTTP
 * connection (?toolsets=), because 64 tools in every listing — users, keys and
 * webhooks beside the page being written — made agents slower to pick the right
 * one. Roles still decide what may be CALLED; toolsets only decide what is
 * listed. Every tool is in exactly one toolset (checked as it registers).
 */
const TOOLSETS = {
  content: [
    "list_tree", "list_content", "get_content", "list_content_types", "list_sites", "list_versions",
    "create_content", "update_content", "set_field", "duplicate_content", "copy_variant", "move_content",
    "discard_draft", "restore_version", "publish_content", "unpublish_content", "trash_content", "restore_content",
    "list_assets", "upload_asset", "create_upload_link", "search_stock_images", "update_asset_alt", "delete_asset", "assist_writing",
  ],
  delivery: ["delivery_get", "delivery_list", "delivery_search"],
  schema: [
    "create_content_type", "update_content_type", "list_type_templates", "create_type_template", "update_type_template",
    "delete_type_template", "instantiate_type_template", "export_type_templates", "import_type_templates",
  ],
  redirects: ["list_redirects", "create_redirect", "update_redirect", "delete_redirect", "test_redirect", "list_not_found"],
  experiments: ["list_experiments", "get_experiment", "create_experiment", "update_experiment", "start_experiment", "pause_experiment", "end_experiment"],
  forms: ["list_forms", "list_form_submissions", "export_form_submissions", "erase_form_submissions"],
  admin: [
    "set_start_page", "list_users", "create_user", "update_user", "delete_user", "list_delivery_keys", "create_delivery_key",
    "rename_delivery_key", "revoke_delivery_key", "list_webhooks", "create_webhook", "delete_webhook", "list_audit",
  ],
} as const satisfies Record<string, readonly string[]>;
export type Toolset = keyof typeof TOOLSETS;
const isToolset = (name: string): name is Toolset => Object.hasOwn(TOOLSETS, name);
export const TOOLSET_NAMES = Object.keys(TOOLSETS).filter(isToolset);
export const TOOLSET_OF = new Map<string, Toolset>(TOOLSET_NAMES.flatMap((set) => TOOLSETS[set].map((name) => [name, set] as const)));

/** "content,redirects" | "all" | "" (the default) → the toolsets to list. An
 *  unknown name throws rather than falling back: a typo that silently listed
 *  the default would look like the setting worked. */
export function parseToolsets(raw: string | null | undefined): Set<Toolset> {
  const names = (raw ?? "").split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) return new Set(["content"]);
  if (names.includes("all")) return new Set(TOOLSET_NAMES);
  const unknown = names.filter((n) => !isToolset(n));
  if (unknown.length) {
    throw new Error(`Unknown toolset ${unknown.map((n) => `"${n}"`).join(", ")}. Use a comma list of: ${TOOLSET_NAMES.join(", ")} — or all.`);
  }
  return new Set(names.filter(isToolset));
}
export const bootToolsets = (() => {
  try {
    return parseToolsets(process.env.PAPERBOY_TOOLSETS);
  } catch (err) {
    console.error(`[paperboy-mcp] PAPERBOY_TOOLSETS: ${errorMessage(err)}`);
    process.exit(1);
  }
})();

/** Tools over data every site shares (writing content types, templates, users,
 *  the audit log, the AI config): a `site` argument would be ignored, so they
 *  don't offer one. A type's own scope is its `siteId`; listing types is per
 *  site (the shared ones plus that site's own). */
export const INSTANCE_WIDE_TOOLS = new Set([
  "create_content_type", "update_content_type", "list_type_templates", "create_type_template",
  "update_type_template", "delete_type_template", "instantiate_type_template", "export_type_templates", "import_type_templates",
  "list_users", "create_user", "update_user", "delete_user", "list_audit", "assist_writing",
]);

/** Retired tool names (#121): calling one answers with what replaced it. */
export const RETIRED_TOOLS: Record<string, string> = {
  list_trash: "list_trash was merged into list_content: call it with {kind: \"trash\"}.",
  list_locales: "list_locales was merged into list_sites: read its `locales` field.",
  import_stock_image: "import_stock_image was merged into upload_asset: call it with {stockImageId}.",
  delete_form_submission: "delete_form_submission was merged into erase_form_submissions: call it with {submissionId}.",
  publish: "publish was renamed to publish_content (same arguments).",
  unpublish: "unpublish was renamed to unpublish_content (same arguments).",
  ai_assist: "ai_assist was renamed to assist_writing (same arguments).",
};

/** Writes that remove or take down data (MCP `destructiveHint`). Trash is
 *  absent on purpose: restore_content undoes it. */
const DESTRUCTIVE_TOOLS = new Set([
  "unpublish_content", "discard_draft", "copy_variant", "restore_version", "delete_asset", "erase_form_submissions",
  "delete_type_template", "delete_redirect", "delete_user", "revoke_delivery_key", "delete_webhook",
  // Ends a test for good; with apply it rewrites the page's area.
  "end_experiment",
  // Replace a whole definition or list: what the call leaves out is gone.
  "update_content_type", "update_type_template", "update_user", "import_type_templates", "instantiate_type_template",
]);
/** Writes where repeating the same call leaves the same state (MCP `idempotentHint`). */
const IDEMPOTENT_TOOLS = new Set([
  "update_content", "set_field", "move_content", "update_content_type", "update_type_template",
  "update_asset_alt", "set_start_page", "update_redirect", "update_user", "rename_delivery_key",
  "update_experiment", "start_experiment", "pause_experiment",
]);
/** Tools that reach a service outside this CMS (stock provider, AI model, arbitrary URL). */
const OPEN_WORLD_TOOLS = new Set(["search_stock_images", "upload_asset", "assist_writing"]);
const isReadOnlyTool = (name: string) => name === "assist_writing" || /^(list|get|delivery|search|test|export)_/.test(name);

export function toolAnnotations(name: string): ToolAnnotations {
  const openWorldHint = OPEN_WORLD_TOOLS.has(name);
  if (isReadOnlyTool(name)) return { readOnlyHint: true, openWorldHint };
  return { readOnlyHint: false, destructiveHint: DESTRUCTIVE_TOOLS.has(name), idempotentHint: IDEMPOTENT_TOOLS.has(name), openWorldHint };
}

export const toolsetList = (sets: Iterable<Toolset>) => TOOLSET_NAMES.filter((n) => new Set(sets).has(n)).join(",");
