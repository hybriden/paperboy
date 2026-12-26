import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "./client.js";
import { must } from "./narrow.js";
import { Errors } from "./errors.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { site, webhook, webhookDelivery } from "./schema.js";

export interface WebhookEvent {
  event: "content.published" | "content.unpublished";
  siteId: string;
  documentId: string;
  type: string;
  kind: string;
  locale: string;
  name: string;
  urlPath: string | null;
  at: string;
}

export interface FormSubmittedEvent {
  event: "form.submitted";
  formId: string;
  formName: string;
  submissionId: string;
  siteId: string;
  locale: string;
  at: string;
  notifyEmail?: string;
  values?: Record<string, unknown>;
  fields?: { name: string; label: string; kind: string }[];
}

export type DeliveryChangeReason =
  | "moved"
  | "sorted"
  | "trashed"
  | "variant-deleted"
  | "start-page"
  | "site-settings"
  | "asset"
  | "redirects"
  | "content-type"
  | "locale"
  | "experiment";

export interface DeliveryChangedEvent {
  event: "delivery.changed";
  siteId: string;
  reason: DeliveryChangeReason;
  documentId?: string;
  at: string;
}

export type AnyWebhookEvent = WebhookEvent | FormSubmittedEvent | DeliveryChangedEvent;

export function announceDeliveryChange(db: Database, siteId: string | null, reason: DeliveryChangeReason, documentId?: string): void {
  markDeliveryChanged(db);
  void (async () => {
    const siteIds = siteId ? [siteId] : (await db.select({ id: site.id }).from(site)).map((r) => r.id);
    const at = new Date().toISOString();
    await Promise.all(siteIds.map((id) => dispatchWebhooks(db, { event: "delivery.changed", siteId: id, reason, ...(documentId ? { documentId } : {}), at })));
  })().catch((err: unknown) => console.error(`[paperboy] delivery.changed (${reason}) webhook dispatch failed:`, err));
}

const deliveryListeners = new Set<() => void>();

export function onDeliveryChange(listener: () => void): () => void {
  deliveryListeners.add(listener);
  return () => deliveryListeners.delete(listener);
}

export function markDeliveryChanged(db: Database): void {
  for (const listener of deliveryListeners) listener();
  void db.execute(sql`SELECT nextval('delivery_epoch')`).catch((err: unknown) => console.error("[paperboy] delivery_epoch bump failed:", err));
}

const WEBHOOK_TIMEOUT_MS = 5000;

// Why: These carry visitors' personal data, so a subscription to everything must not receive them; they are asked for by name.
const PII_EVENTS = new Set<string>(["form.submitted"]);

export function signPayload(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

const INTERNAL_RANGES = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  INTERNAL_RANGES.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["64:ff9b::", 96],
] as const) {
  INTERNAL_RANGES.addSubnet(net, prefix, "ipv6");
}

function isInternalAddress(ip: string): boolean {
  const family = isIP(ip);
  return family === 0 || INTERNAL_RANGES.check(ip, family === 6 ? "ipv6" : "ipv4");
}

async function assertPublicWebhookUrl(rawUrl: string): Promise<string[] | undefined> {
  if (process.env.PAPERBOY_WEBHOOK_ALLOW_PRIVATE === "true") {
    assertHttpUrl(rawUrl, "Webhook URL");
    return undefined;
  }
  return assertPublicHttpUrl(rawUrl, "Webhook URL");
}

function assertHttpUrl(rawUrl: string, what: string): URL {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw Errors.badRequest(`${what} must be a valid http(s) URL`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw Errors.badRequest(`${what} must be a valid http(s) URL`);
  return u;
}

export async function assertPublicHttpUrl(rawUrl: string, what: string): Promise<string[]> {
  const u = assertHttpUrl(rawUrl, what);
  // Why: URL.hostname keeps the brackets of an IPv6 address, which isIP does not accept.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs: string[];
  if (isIP(host)) {
    addrs = [host];
  } else {
    try {
      addrs = (await lookup(host, { all: true })).map((r) => r.address);
    } catch {
      throw Errors.badRequest(`${what} host could not be resolved`);
    }
  }
  if (!addrs.length || addrs.some(isInternalAddress)) {
    throw Errors.badRequest(`${what} must point to a public host (loopback/link-local/private addresses are not allowed)`);
  }
  return addrs;
}

export function pinnedLookup(addresses: string[]) {
  const found = addresses.map((address) => ({ address, family: isIP(address) }));
  return (_host: string, opts: { all?: boolean }, cb: (err: Error | null, address: string | typeof found, family?: number) => void) => {
    if (opts.all) return cb(null, found);
    const first = must(found[0], "a vetted address");
    return cb(null, first.address, first.family);
  };
}

export interface WebhookPostInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}
export interface WebhookResponse {
  status: number;
  headers: { get(name: string): string | null };
}

// Why: Pinning changes only where the bytes go: TLS still validates the certificate against the URL's hostname.
function postPinned(url: string, init: WebhookPostInit, addresses?: string[]): Promise<WebhookResponse> {
  const u = new URL(url);
  const request = u.protocol === "https:" ? httpsRequest : httpRequest;
  const headers = { ...init.headers, ...(init.body !== undefined ? { "content-length": String(Buffer.byteLength(init.body)) } : {}) };
  const options = {
    method: init.method ?? "POST",
    headers,
    signal: init.signal,
    lookup: addresses?.length ? pinnedLookup(addresses) : undefined,
  };
  return new Promise((resolve, reject) => {
    const req = request(u, options, (res) => {
      res.destroy(); // Why: The body is not needed, and destroying the response frees the socket.
      resolve({
        status: res.statusCode ?? 0,
        headers: {
          get: (name) => {
            const v = res.headers[name.toLowerCase()];
            return (Array.isArray(v) ? v[0] : v) ?? null;
          },
        },
      });
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

// Why: Each hop is checked and pinned, or a redirect or second DNS answer could send the signed POST to an internal address.
export async function postFollowingRedirectsSafely(
  url: string,
  init: WebhookPostInit,
  assertAllowed: (url: string) => Promise<string[] | undefined | void>,
  maxHops = 3,
): Promise<WebhookResponse> {
  let current = url;
  for (let hop = 0; hop < maxHops; hop++) {
    const vetted = await assertAllowed(current);
    const res = await postPinned(current, init, Array.isArray(vetted) ? vetted : undefined);
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get("location");
    if (!location) throw Errors.badRequest("Webhook delivery failed: redirect without a location header");
    current = new URL(location, current).toString();
  }
  throw Errors.badRequest(`Webhook delivery failed: too many redirects (>${maxHops})`);
}

export async function listWebhooks(db: Database, ctx: AccessContext) {
  requirePermission(ctx, "webhook.manage");
  const rows = await db.select().from(webhook).where(eq(webhook.siteId, ctx.siteId)).orderBy(desc(webhook.id));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    url: r.url,
    events: r.events ?? [],
    active: r.active,
    lastStatus: r.lastStatus,
    lastAt: r.lastAt ? r.lastAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function createWebhook(
  db: Database,
  ctx: AccessContext,
  input: { name: string; url: string; events?: string[] },
): Promise<{ id: number; secret: string }> {
  requirePermission(ctx, "webhook.manage");
  await assertPublicWebhookUrl(input.url);
  const secret = `whsec_${nanoid(32)}`;
  const rows = await db
    .insert(webhook)
    .values({ siteId: ctx.siteId, name: input.name, url: input.url, secret, events: input.events ?? [], createdBy: ctx.userId })
    .returning({ id: webhook.id });
  return { id: must(rows[0], "the new webhook").id, secret };
}

export async function deleteWebhook(db: Database, ctx: AccessContext, id: number): Promise<void> {
  requirePermission(ctx, "webhook.manage");
  const removed = await db
    .delete(webhook)
    .where(and(eq(webhook.id, id), eq(webhook.siteId, ctx.siteId)))
    .returning({ id: webhook.id });
  if (!removed[0]) throw Errors.notFound("Webhook");
}

export async function dispatchWebhooks(
  db: Database,
  payload: AnyWebhookEvent,
): Promise<{ id: number; status: number | null; ok: boolean }[]> {
  if (payload.event !== "form.submitted") markDeliveryChanged(db);
  const hooks = await db
    .select()
    .from(webhook)
    .where(and(eq(webhook.active, true), eq(webhook.siteId, payload.siteId)));
  const subscribed = hooks.filter((h) => {
    const evts = h.events ?? [];
    if (evts.includes(payload.event)) return true;
    return evts.length === 0 && !PII_EVENTS.has(payload.event);
  });
  const body = JSON.stringify(payload);
  return Promise.all(
    subscribed.map(async (h) => {
      let status: number | null = null;
      let error: string | null = null;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), WEBHOOK_TIMEOUT_MS);
        try {
          const res = await postFollowingRedirectsSafely(
            h.url,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-paperboy-event": payload.event,
                "x-paperboy-signature": signPayload(h.secret, body),
              },
              body,
              signal: ac.signal,
            },
            assertPublicWebhookUrl,
          );
          status = res.status;
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      await db.insert(webhookDelivery).values({ webhookId: h.id, event: payload.event, status, error });
      await db.update(webhook).set({ lastStatus: status, lastAt: new Date() }).where(eq(webhook.id, h.id));
      return { id: h.id, status, ok: status != null && status >= 200 && status < 300 };
    }),
  );
}

export async function runWebhookDeliveryRetention(db: Database, days: number, now: Date = new Date()): Promise<{ deleted: number }> {
  if (!days || days <= 0) return { deleted: 0 };
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const res = await db.delete(webhookDelivery).where(lte(webhookDelivery.ts, cutoff)).returning({ id: webhookDelivery.id });
  return { deleted: res.length };
}
