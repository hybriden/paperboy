import {
  adminCreateUser,
  adminDeleteUser,
  adminUpdateUser,
  createDeliveryKey,
  createWebhook,
  deleteWebhook,
  listAudit,
  listDeliveryKeys,
  listUsers,
  listWebhooks,
  renameDeliveryKey,
  revokeDeliveryKey,
} from "@paperboy/db";
import { RoleName } from "@paperboy/shared";
import { z } from "zod";
import { ctx, db, mcpAudit, requireCrossSiteToken } from "../session.js";
import { tool } from "../registry.js";

const ROLES_ARG = z.array(RoleName).describe("Admin = everything; Editor = all content + publish + form submissions; Author = write content within its sections; Viewer = read-only.");
const SECTIONS_ARG = z.array(z.string()).optional().describe("documentIds of top-level pages this user is limited to (its subtree). Omit or [] for the whole site.");

export function registerAdminTools(): void {
  /* ---------------------------- platform admin --------------------------- */
  tool("list_users", "user.manage", "List every CMS user account (admin editors, not website visitors), oldest first, all in one call (no paging): id, email, name, roles, section scopes, locked flag and createdAt. Users are shared by every site. Requires user.manage (Admin). Use an id from here with update_user or delete_user; to add someone, create_user.", {}, () => {
    requireCrossSiteToken("Listing users");
    return listUsers(db, ctx());
  });
  tool("create_user", "user.manage", "Create a CMS user account (an editor of the admin, not a website visitor) that signs in with this email and password. Users and roles are instance-wide, so they apply in every site; sections narrow what they can edit. Admin only, with a token not limited to one site. Returns {id}; fails if the email is taken. Give the password to the person out of band — they can change it and enable 2FA themselves. To change an existing account use update_user.", { email: z.email().describe("Sign-in email address; must be unique."), name: z.string().describe("Display name, e.g. 'Kari Nordmann'."), password: z.string().min(10).describe("Initial password, at least 10 characters."), roles: ROLES_ARG.min(1), sections: SECTIONS_ARG },
    async (a) => { requireCrossSiteToken("User management"); const id = await adminCreateUser(db, ctx(), a); await mcpAudit("user.create", null, null, { email: a.email, roles: a.roles }); return { id }; });
  tool("update_user", "user.manage", "Change a user's name, roles and/or section scopes (Admin only). Omitted fields are kept; roles and sections REPLACE the current lists. Changes apply from the user's next request. Use it to promote, demote or narrow someone; removing every role locks them out without deleting the account (delete_user removes it). Taking Admin from the last Admin is refused. Users span every site, so it needs a token for every site. Returns {ok:true}.", { id: z.string().describe("The user's id from list_users."), name: z.string().optional().describe("New display name."), roles: ROLES_ARG.optional(), sections: SECTIONS_ARG },
    async ({ id, ...rest }) => { requireCrossSiteToken("User management"); await adminUpdateUser(db, ctx(), id, rest); await mcpAudit("user.update", null, null, { id }); return { ok: true }; });
  tool("delete_user", "user.manage", "Permanently delete a user account (Admin only): they can no longer sign in and their browser sessions end. Content they wrote stays. You cannot delete yourself or the last Admin. Irreversible, and users span every site (needs a token for every site). To only take away access, remove their roles with update_user instead. Returns {ok:true}.", { id: z.string().describe("The user's id from list_users.") },
    async ({ id }) => { requireCrossSiteToken("User management"); await adminDeleteUser(db, ctx(), id); await mcpAudit("user.delete", null, null, { id }); return { ok: true }; });
  tool("list_delivery_keys", "deliverykey.manage", "List this site's Delivery API keys — the credentials a website uses to read content — newest first, all at once: id, name, type (public | preview) and timestamps. Secrets are never shown again after creation, so a lost one means a new key (create_delivery_key). Use an id from here with rename_delivery_key or revoke_delivery_key. Admin only.", {}, () => listDeliveryKeys(db, ctx()));
  tool("create_delivery_key", "deliverykey.manage", "Mint a Delivery API key for this site (Admin only). A public key reads published content only — safe for a website build; a preview key also reads drafts, so keep it server-side. Returns {key}: the secret, shown ONCE — store it now. Manage existing keys with list_delivery_keys, rename_delivery_key and revoke_delivery_key.", { name: z.string().describe("Label for where it is used, e.g. 'Astro site production'."), type: z.enum(["public", "preview"]).describe("public = published only; preview = drafts too.") },
    async ({ name, type }) => { const r = await createDeliveryKey(db, ctx(), name, type); await mcpAudit("deliverykey.create", null, null, { name, type }); return r; });
  tool("rename_delivery_key", "deliverykey.manage", "Change a Delivery API key's label (Admin only), e.g. after a site moves hosts. The secret, its type and its access are unchanged, so nothing using it breaks. To cut a key off use revoke_delivery_key; a key's type can't change, so mint a new one with create_delivery_key. Returns {ok:true}.", { id: z.number().describe("The key's id from list_delivery_keys."), name: z.string().min(1).describe("The new label.") },
    async ({ id, name }) => { await renameDeliveryKey(db, ctx(), id, name); await mcpAudit("deliverykey.rename", null, null, { id, name }); return { ok: true }; });
  tool("revoke_delivery_key", "deliverykey.manage", "Revoke a Delivery API key (Admin only): every request using it is refused from now on, so a website still using it stops getting content. Irreversible — mint a new key with create_delivery_key (and deploy it) BEFORE revoking one a live site uses. To change only its label, use rename_delivery_key. Returns {ok:true}.", { id: z.number().describe("The key's id from list_delivery_keys.") },
    async ({ id }) => { await revokeDeliveryKey(db, ctx(), id); await mcpAudit("deliverykey.revoke", null, null, { id }); return { ok: true }; });
  tool("list_webhooks", "webhook.manage", "List this site's outbound webhooks, newest first, all at once: id, name, target url, subscribed events and status. Secrets are not shown. Use it to check what a frontend's cache or rebuild hook is subscribed to; to change one, delete_webhook then create_webhook (there is no update). Admin only.", {}, () => listWebhooks(db, ctx()));
  tool("create_webhook", "webhook.manage", "Subscribe a URL to this site's events (Admin only): Paperboy POSTs a JSON payload signed with HMAC-SHA256 on each event, e.g. to trigger a static-site rebuild or purge a cache. Private-network URLs are refused. Each POST carries the event in x-paperboy-event and the signature in x-paperboy-signature (sha256=<hex HMAC of the body>). Returns {id, secret}: the signing secret is shown ONCE, so store it to verify deliveries. See existing hooks with list_webhooks; remove one with delete_webhook.", { name: z.string().describe("Label, e.g. 'Netlify rebuild'."), url: z.string().describe("Public https:// endpoint to POST to."), events: z.array(z.string()).optional().describe("Events to send: content.published, content.unpublished, delivery.changed (output changed without a publish: moves, sorting, settings…), form.submitted. Omit or [] for every event EXCEPT form.submitted, which carries visitor personal data and must be named.") },
    async (a) => { const r = await createWebhook(db, ctx(), a); await mcpAudit("webhook.create", null, null, { name: a.name }); return r; });
  tool("delete_webhook", "webhook.manage", "Permanently delete one of this site's webhooks (Admin only). Events are sent at the moment they happen and never queued, so nothing is pending: from now on its URL simply receives no more events, and its signing secret is gone. Irreversible. There is no update_webhook — to change a URL or event list, delete it and create_webhook again (the new one gets a new secret). Returns {ok:true}.", { id: z.number().describe("The webhook's id from list_webhooks.") },
    async ({ id }) => { await deleteWebhook(db, ctx(), id); await mcpAudit("webhook.delete", null, null, { id }); return { ok: true }; });
  tool("list_audit", "audit.read", "Read the append-only audit log, newest first: who did what (create, publish, delete, login, export…), when, to which document, from which surface (ip 'mcp' = agent). Each row has id, ts, actorUserId, action, documentId, locale, ip and detail. Use it to find out who changed something; for what an item looked like before, use list_versions instead. Requires audit.read and a token not limited to one site.",
    {
      limit: z.number().optional().describe("Rows to return, 1-500 (default 100)."),
      before: z.number().optional().describe("Paging cursor: the id of the oldest row you already have."),
      action: z.string().optional().describe("Action prefix, e.g. 'content.' (a whole category) or 'content.publish'."),
      actorUserId: z.string().optional().describe("Only actions by this user id (from list_users)."),
      documentId: z.string().optional().describe("Only actions on this document."),
      from: z.string().optional().describe("Earliest time, ISO 8601, e.g. '2026-10-01T00:00:00Z'."),
      to: z.string().optional().describe("Latest time, ISO 8601."),
    },
    (a) => { requireCrossSiteToken("The audit log"); return listAudit(db, ctx(), a); });
}
