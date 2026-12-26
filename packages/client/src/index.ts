/**
 * @paperboycms/client — the typed Delivery API client.
 *
 * A thin, ZERO-dependency wrapper over the Delivery API's HTTP contract. The
 * types mirror @paperboy/shared (the same Zod schemas the server serializes
 * with — parity is asserted at compile time in the monorepo's SDK test), so a
 * consumer is end-to-end typed without codegen.
 *
 *   const cms = createClient({ baseUrl: "https://cms.example.com", key: "pk_live_…" });
 *   const post = await cms.getBySlug<BlogPostData>("hello-world", { locale: "en", populate: 2 });
 *   const { items, total } = await cms.list("BlogPost", { sort: "-data.publishDate", limit: 10 });
 *
 * Two-token model: a `pk_live_…` key sees PUBLISHED content only; a `prv_…`
 * key sees drafts (use it server-side only — e.g. Next.js Draft Mode).
 */

import { visitorAddressHeader } from "./client-address.js";

/**
 * A delivered content item — the Delivery API's resolved output shape.
 * Mirrors @paperboy/shared's DeliveryContent (compile-time parity-checked in
 * the monorepo) so this package ships with zero dependencies.
 */
/**
 * Normalized SEO + schema.org block, computed server-side and present on every
 * PAGE item (null for blocks/globals). Render the meta tags + `jsonLd` directly.
 * Origin-dependent URLs are RELATIVE (`canonicalPath`, breadcrumb `urlPath`) —
 * absolutize them against your site origin, add the @id/url on `jsonLd`, and
 * link it to the site's identity: the SiteSettings global's `jsonLd` when its
 * type declares a schemaType (render it once per page).
 */
export interface DeliverySeo {
  title: string;
  description: string | null;
  /** Relative path (or an absolute URL if the editor entered one in canonicalUrl). */
  canonicalPath: string | null;
  /** "index, follow" / "noindex, follow"; always "noindex, nofollow" in preview. */
  robots: string;
  og: {
    title: string;
    description: string | null;
    type: string;
    image: { url: string; alt: string } | null;
    siteName: string | null;
  };
  twitter: { card: string };
  /** schema.org page-entity node; add @id/url/publisher on the frontend. */
  jsonLd: Record<string, unknown>;
  /** Standalone schema.org nodes for blocks on this page whose type declares a
   *  schemaType (an FAQ block's FAQPage). Absent when there are none; render
   *  each beside `jsonLd`. */
  jsonLdParts?: Array<Record<string, unknown>>;
  /** Ancestor trail incl. self (root→leaf); urlPath null when not addressable. */
  breadcrumb: Array<{ name: string; urlPath: string | null }>;
}

export interface DeliveryContent {
  documentId: string;
  type: string;
  /** page | block | global — render pages in content areas as teasers (urlPath), blocks by type. */
  kind: "page" | "block" | "global";
  locale: string;
  name: string;
  slug: string | null;
  /** Hierarchical URL path (pages only) — null for blocks or no-leak-hidden ancestors. */
  urlPath: string | null;
  /** Cache-version: bumped on publish; used for ETag / cache busting. */
  cv: number;
  data: Record<string, unknown>;
  /** Public field name → declared field type ("text" | "markdown" | "richtext"
   *  | "contentArea" | "image" | "reference" | "boolean" | "number" |
   *  "datetime" | "select" | "link"). Render each field by its SCHEMA type
   *  rather than sniffing the value's shape. Private fields are never listed. */
  fieldTypes: Record<string, string>;
  /** Ready-to-render form contract — present only on a Form. */
  form?: FormSpec;
  /** Normalized SEO/schema.org contract — present on pages, null otherwise. */
  seo: DeliverySeo | null;
  /** schema.org node of a GLOBAL whose type declares a schemaType — a
   *  SiteSettings typed "Organization" is the site's identity. Absent otherwise. */
  jsonLd?: Record<string, unknown>;
  /** Running A/B experiments on this page's content areas. The areas in `data`
   *  are version A (the control); `applyExperiments` swaps in the visitor's
   *  version. Absent when none run. */
  experiments?: DeliveryExperiment[];
}

/* ----------------------------- A/B experiments ----------------------------- */

/** One A/B experiment on a page: alternative versions of one content area. */
export interface DeliveryExperiment {
  id: number;
  /** The content area under test. */
  area: string;
  /** "form" (a form on the page) or "event:<name>" (report it as a conversion). */
  goal: string;
  /** Preview only: drafts and paused experiments ship there too. */
  status?: "draft" | "running" | "paused" | "ended";
  /** Version A has no blocks: it is the area itself. */
  arms: Array<{ key: "a" | "b" | "c" | "d"; weight: number; blocks?: unknown[] }>;
}

/** What a frontend reports back for the A/B counts (see `reportTraffic`). */
export interface ExperimentExposure {
  experimentId: number;
  arm: "a" | "b" | "c" | "d";
}

/** 32-bit FNV-1a, identical to @paperboy/shared's (client-experiments.test.ts pins them). */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The version a visitor sees: deterministic for (experiment, visitor). No
 * visitor key → the control, which is also what robots get (never decide by
 * user agent: showing crawlers something else is cloaking).
 */
export function assignArm(experimentId: number | string, visitorKey: string | null | undefined, arms: ReadonlyArray<{ key: string; weight: number }>): string {
  const control = arms.find((a) => a.key === "a")?.key ?? arms[0]?.key ?? "a";
  const total = arms.reduce((s, a) => s + Math.max(0, a.weight), 0);
  if (!visitorKey || total <= 0) return control;
  const bucket = (fnv1a(`${experimentId}:${visitorKey}`) % 10_000) / 10_000;
  let edge = 0;
  let last = control;
  for (const a of arms) {
    edge += Math.max(0, a.weight) / total;
    if (bucket < edge) return a.key;
    last = a.key;
  }
  return last;
}

function forcedArms(force: string): Map<string, string> {
  const forced = new Map<string, string>();
  for (const pair of force.split(",")) {
    const [id, arm] = pair.trim().split(":");
    if (id && arm) forced.set(id, arm);
  }
  return forced;
}

/**
 * Swap each experiment's area for the visitor's version, so the render helpers
 * (`contentAreas`, `blockData`) work unchanged. Returns the exposures to report
 * with `reportTraffic` (server-side, after rendering, never awaited by it).
 *
 * - `visitorKey`: in consent mode, a first-party random id set ONLY after the
 *   visitor consented; in cookieless mode, a fresh random value per page view.
 *   Omitted → everyone sees A and nothing is counted.
 * - `force`: preview's `?pbab=<experimentId>:<arm>[,…]`, honoured only when
 *   you passed the preview check. Forced views are never counted.
 */
export function applyExperiments<T extends DeliveryContent>(item: T, opts: { visitorKey?: string | null; force?: string | null } = {}): { item: T; exposures: ExperimentExposure[] } {
  if (!item.experiments?.length) return { item, exposures: [] };
  const forced = forcedArms(opts.force ?? "");
  const data = { ...item.data };
  const exposures: ExperimentExposure[] = [];
  for (const e of item.experiments) {
    const pick = forced.get(String(e.id));
    const arm = e.arms.find((a) => a.key === (pick ?? assignArm(e.id, opts.visitorKey, e.arms))) ?? e.arms[0];
    if (!arm) continue;
    if (arm.blocks) data[e.area] = arm.blocks;
    // Count real visitors in running experiments only: not forced previews, not keyless (all-A) traffic.
    if (!pick && opts.visitorKey && (e.status === undefined || e.status === "running")) exposures.push({ experimentId: e.id, arm: arm.key });
  }
  return { item: { ...item, data }, exposures };
}

/* ------------------------------- forms ----------------------------------- */

/** One field of a delivered form. Render by `kind`, never by guessing. */
export interface FormField {
  kind: "text" | "email" | "textarea" | "number" | "date" | "select" | "radio" | "checkbox" | "consent" | "static";
  /** The submission key. Empty for `static`, which collects no answer. */
  name: string;
  label: string;
  required: boolean;
  helpText?: string;
  placeholder?: string;
  /** The editor's own error copy — show this instead of a generic message. */
  errorMessage?: string;
  rows?: number;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  choices?: { value: string; label: string }[];
  heading?: string;
  text?: unknown;
}

/**
 * A form as delivered: everything needed to render it, and nothing that only
 * the server should know. The rules here are the same ones the submit endpoint
 * enforces, so client-side validation is a courtesy, never the gate.
 */
export interface FormSpec {
  title: string;
  intro?: unknown;
  fields: FormField[];
  submitLabel: string;
  confirmation: "message" | "redirect";
  confirmationText?: unknown;
  redirectTo?: { href: string; text?: string } | null;
  /** Render a Turnstile widget and pass its token to `submitForm`. */
  turnstile: boolean;
  /** Name for the hidden input a bot fills and a human never sees. */
  honeypotField: string;
  minFillMs: number;
}

export interface FormConfirmation {
  type: "message" | "redirect";
  text?: unknown;
  redirectTo?: { href: string; text?: string } | null;
}

export type FormSubmitResult =
  | { ok: true; submissionId: string; confirmation: FormConfirmation }
  | { ok: false; fields: Record<string, string> };

/** The form spec of a delivered item, or null when it isn't a form. */
export function formOf(content: { form?: FormSpec } | null | undefined): FormSpec | null {
  return content?.form ?? null;
}

/**
 * Start the fill timer. Call when the form renders and pass `elapsed()` to
 * `submitForm`: a submission completed faster than a human could type is
 * discarded, and a form that reports nothing loses that protection.
 */
export function formTimer(): { elapsed: () => number } {
  const started = Date.now();
  return { elapsed: () => Date.now() - started };
}

const INPUT_TYPES: ReadonlyMap<FormField["kind"], string> = new Map<FormField["kind"], string>([
  ["email", "email"],
  ["number", "number"],
  ["date", "date"],
  ["checkbox", "checkbox"],
  ["consent", "checkbox"],
  ["text", "text"],
]);

function constraintAttrs(field: FormField): Record<string, string | number> {
  const attrs: Record<string, string | number> = {};
  const type = INPUT_TYPES.get(field.kind);
  if (type) attrs.type = type;
  if (field.minLength != null) attrs.minLength = field.minLength;
  if (field.maxLength != null) attrs.maxLength = field.maxLength;
  if (field.min != null) attrs.min = field.min;
  if (field.max != null) attrs.max = field.max;
  if (field.pattern) attrs.pattern = field.pattern;
  if (field.kind === "textarea" && field.rows) attrs.rows = field.rows;
  return attrs;
}

/**
 * Field attributes for accessible markup, derived from the spec.
 *
 * WCAG-correct by construction: the label is associated by id, help text and
 * error text are announced through `aria-describedby`, a failing field is
 * marked `aria-invalid`, and `required` is set programmatically rather than
 * being implied by an asterisk. Frameworks spread this onto their own inputs —
 * we deliberately never hand back HTML strings.
 */
export function fieldAttrs(
  field: FormField,
  opts: { idPrefix?: string; error?: string; value?: unknown } = {},
): {
  id: string;
  name: string;
  required: boolean;
  describedBy?: string;
  helpId: string;
  errorId: string;
  input: Record<string, string | number | boolean | undefined>;
} {
  const prefix = opts.idPrefix ?? "pb";
  const id = `${prefix}-${field.name || field.kind}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const described = [field.helpText ? helpId : null, opts.error ? errorId : null].filter(Boolean).join(" ");
  const input: Record<string, string | number | boolean | undefined> = {
    id,
    name: field.name,
    required: field.required || undefined,
    "aria-required": field.required || undefined,
    "aria-invalid": opts.error ? true : undefined,
    "aria-describedby": described || undefined,
    placeholder: field.placeholder,
    ...constraintAttrs(field),
  };
  return { id, name: field.name, required: field.required, describedBy: described || undefined, helpId, errorId, input };
}

/** Attributes for the honeypot input: hidden from sight AND from assistive
 *  technology, and never focusable, so no real visitor can fill it by accident. */
export function honeypotAttrs(spec: FormSpec): {
  name: string;
  wrapperStyle: string;
  input: Record<string, string | number | boolean>;
} {
  return {
    name: spec.honeypotField,
    wrapperStyle: "position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden",
    // readOnly keeps it out of a WebMCP form tool's schema (Chrome 156 leaves out
    // readonly and disabled controls only; aria-hidden and display:none are still
    // offered) while it is still submitted and still set by a script-filling bot.
    // An agent filling it would drop a real enquiry as spam behind a 202.
    input: { name: spec.honeypotField, type: "text", tabIndex: -1, autoComplete: "off", "aria-hidden": "true", readOnly: true },
  };
}

/**
 * WebMCP: the two attributes that make a rendered `<form>` a tool an in-browser
 * AI agent can fill (`toolname`, `tooldescription`), from the Form's own title
 * and intro so editors control the wording. Spread them on the `<form>`.
 *
 * Deliberately no `toolautosubmit`: the agent pre-fills and the visitor still
 * clicks Send. Field descriptions come from each control's `<label>`, which
 * `fieldAttrs` already wires up.
 */
export function formToolAttrs(spec: FormSpec): { toolname: string; tooldescription: string } {
  const title = spec.title.trim() || "Form";
  // Tool names allow letters, digits, _ - . (max 128).
  const toolname = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 128) || "form";
  const intro = (typeof spec.intro === "string" ? spec.intro : rtPlainText(spec.intro)).trim();
  return { toolname, tooldescription: intro ? `${title}: ${intro}` : `Fill in the "${title}" form` };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The text of a TipTap doc, blocks separated by a space. */
function rtPlainText(v: unknown): string {
  if (!isObject(v)) return "";
  if (typeof v.text === "string") return v.text;
  const children: unknown[] = Array.isArray(v.content) ? v.content : [];
  return children.map(rtPlainText).filter(Boolean).join(v.type === "paragraph" ? "" : " ");
}

export interface PaperboyClientOptions {
  /** API origin, e.g. "https://cms.example.com" or "http://localhost:8091". */
  baseUrl: string;
  /** Delivery key: pk_live_… (published) or prv_… (preview/drafts). */
  key: string;
  /** Override fetch (tests, polyfills). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Extra RequestInit merged into every request (e.g. Next.js { cache: "no-store" }). */
  fetchInit?: RequestInit;
  /**
   * Opt-in in-memory conditional GETs: replays each URL's ETag via
   * If-None-Match and serves the cached body on 304. Saves bandwidth +
   * server work for hot published content; preview responses are never cached.
   */
  etagCache?: boolean;
}

/** A delivered item with its `data` narrowed to the consumer's field shape. */
export type Delivered<TData = Record<string, unknown>> = Omit<DeliveryContent, "data"> & { data: TData };

export interface GetOptions {
  locale?: string;
  /** Reference/content-area resolution depth (0–4; server clamps). */
  populate?: number;
}

export interface ListOptions extends GetOptions {
  /** Only direct children of this document (e.g. a ListPage's subtree). */
  parentId?: string;
  /** Page size (omit = all items). */
  limit?: number;
  offset?: number;
  /** "name" | "createdAt" (made in the CMS) | "publishedAt" (first published,
   *  or the type's datePublished field) | "modifiedAt" (last published change)
   *  | "data.<field>" — prefix "-" for descending. */
  sort?: string;
  /** Equality filters on data fields, e.g. { author: "Jane" }. */
  filter?: Record<string, string>;
}

export interface SearchOptions {
  type?: string;
  locale?: string;
  limit?: number;
}

export interface MediaOptions {
  /** Target width in px (the server snaps to fixed steps and never enlarges). */
  w?: number;
  format?: "webp" | "avif" | "jpeg" | "png";
  /** Quality 1–100 (snapped server-side). */
  q?: number;
}

/** A non-OK Delivery API response, carrying the status and the server's message. */
export class PaperboyError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: unknown = null,
  ) {
    super(message);
    this.name = "PaperboyError";
  }
}

/**
 * Build a media variant URL (`?w=&format=&q=` — generated once server-side,
 * then served from the variant cache). Non-CMS URLs pass through untouched.
 */
export function mediaUrl(url: string, opts: MediaOptions = {}): string {
  if (!url || !url.includes("/api/v1/media/")) return url;
  const params = new URLSearchParams();
  if (opts.w != null) params.set("w", String(opts.w));
  if (opts.format) params.set("format", opts.format);
  if (opts.q != null) params.set("q", String(opts.q));
  const qs = params.toString();
  return qs ? `${url}${url.includes("?") ? "&" : "?"}${qs}` : url;
}

/** A responsive srcset over the standard width steps (empty for non-CMS URLs). */
export function mediaSrcset(url: string, widths: number[] = [320, 640, 1024, 1600], format: MediaOptions["format"] = "webp"): string {
  if (!url || !url.includes("/api/v1/media/")) return "";
  return widths.map((w) => `${mediaUrl(url, { w, format })} ${w}w`).join(", ");
}

/** Upper bound on the opt-in ETag cache so a long-lived consumer can't leak memory. */
const ETAG_CACHE_MAX = 500;

/** The consumer's `fetchInit.headers` (any HeadersInit — a Headers instance or
 *  an entries array spread to `{}`) with the client's own headers on top. */
function mergeHeaders(extra: RequestInit["headers"], own: Record<string, string>): Record<string, string> {
  return { ...Object.fromEntries(new Headers(extra)), ...own };
}

function isDelivered<T>(body: unknown): body is T | null {
  return typeof body === "object";
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isFormReceipt(body: unknown): body is { submissionId: string; confirmation: FormConfirmation } {
  return isObject(body);
}

function deliveredBody<T>(status: number, body: unknown): T | null {
  if (!isDelivered<T>(body)) throw new PaperboyError(status, `Delivery API ${status} did not answer with a JSON object`, body);
  return body;
}

async function deliveryError(res: Response): Promise<PaperboyError> {
  let message = `Delivery API ${res.status}`;
  let body: unknown = null;
  try {
    body = await res.json();
    const said = isObject(body) ? (body.message ?? body.error) : undefined;
    if (typeof said === "string") message = said;
  } catch {
    /* non-JSON error body */
  }
  if (res.status === 401) message = `${message} — check the delivery key (pk_live_… for published, prv_… for preview)`;
  return new PaperboyError(res.status, message, body);
}

export function createClient(options: PaperboyClientOptions) {
  const base = trimTrailingSlashes(options.baseUrl);
  const doFetch = options.fetch ?? globalThis.fetch;
  if (!doFetch) throw new Error("@paperboycms/client: no fetch available — pass options.fetch");
  const etags = options.etagCache ? new Map<string, { etag: string; body: unknown }>() : null;

  async function request<T>(path: string, params: Record<string, string | number | undefined>): Promise<{ status: number; body: T | null }> {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      // Drop empty SCALAR options (absent locale/sort/etc.), but keep an explicit
      // empty `data.<field>` filter — "" is a meaningful equality the server honors
      // (match items whose field is empty/absent); dropping it would silently widen
      // the result set (garbage-in / wrong-out).
      if (v === "" && !k.startsWith("data.")) continue;
      search.set(k, String(v));
    }
    const qs = search.toString();
    const url = `${base}/api/v1/delivery${path}${qs ? `?${qs}` : ""}`;

    const headers: Record<string, string> = { authorization: `Bearer ${options.key}` };
    const cached = etags?.get(url);
    if (cached) headers["if-none-match"] = cached.etag;

    const res = await doFetch(url, { ...options.fetchInit, headers: mergeHeaders(options.fetchInit?.headers, headers) });

    if (res.status === 304 && cached) return { status: 200, body: deliveredBody<T>(200, cached.body) };
    if (res.status === 404) return { status: 404, body: null };
    if (!res.ok) throw await deliveryError(res);

    const body = deliveredBody<T>(res.status, await res.json());
    const etag = res.headers.get("etag");
    if (etags && etag) {
      // Bounded LRU: cap the cache so a long-lived consumer browsing an unbounded
      // URL/filter key space can't leak memory. Map keeps insertion order — drop
      // the oldest when over the cap, and refresh recency by re-inserting on write.
      etags.delete(url);
      etags.set(url, { etag, body });
      const oldest = etags.keys().next();
      if (etags.size > ETAG_CACHE_MAX && !oldest.done) etags.delete(oldest.value);
    }
    return { status: res.status, body };
  }

  return {
    /** One item by documentId — null when missing or not visible to this key. */
    async getById<TData = Record<string, unknown>>(documentId: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>(`/content/${encodeURIComponent(documentId)}`, { locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    /** One item by its slug (flat lookup — see getByPath for hierarchical URLs). */
    async getBySlug<TData = Record<string, unknown>>(slug: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/content/by-slug", { slug, locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    /** Resolve a hierarchical URL path built from the page tree, e.g. "/about/team". */
    async getByPath<TData = Record<string, unknown>>(path: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/content/by-path", { path, locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    /** The configured start page (served at "/"). */
    async startPage<TData = Record<string, unknown>>(opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/start", { locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    /** A global singleton by type (site settings, navigation, …). */
    async global<TData = Record<string, unknown>>(type: string, opts: Pick<GetOptions, "locale"> = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>(`/globals/${encodeURIComponent(type)}`, { locale: opts.locale });
      return r.body;
    },

    /**
     * List content of a type and/or a page's children, with pagination,
     * sorting and field filters. `total` ignores pagination.
     */
    async list<TData = Record<string, unknown>>(type: string | null, opts: ListOptions = {}): Promise<{ items: Delivered<TData>[]; total: number; cv: number }> {
      const params: Record<string, string | number | undefined> = {
        type: type ?? undefined,
        parentId: opts.parentId,
        locale: opts.locale,
        populate: opts.populate,
        limit: opts.limit,
        offset: opts.offset,
        sort: opts.sort,
      };
      for (const [field, value] of Object.entries(opts.filter ?? {})) params[`data.${field}`] = value;
      const r = await request<{ items: Delivered<TData>[]; total: number; cv: number }>("/content", params);
      return r.body ?? { items: [], total: 0, cv: 0 };
    },

    /** Site search over delivered content (name + public field text): pages only unless `type` is given, words stemmed per locale, the last word matched as a prefix. */
    async search<TData = Record<string, unknown>>(query: string, opts: SearchOptions = {}): Promise<{ items: Delivered<TData>[]; total: number }> {
      const r = await request<{ items: Delivered<TData>[]; total: number }>("/search", { q: query, type: opts.type, locale: opts.locale, limit: opts.limit });
      return r.body ?? { items: [], total: 0 };
    },

    /**
     * Submit a form. One of two writes this client makes (with `reportTraffic`).
     *
     * `elapsedMs` is how long the visitor had the form open — send the real
     * number (see `formTimer`), because an implausibly fast submission is
     * silently discarded as a bot. Pass `idempotencyKey` (any uuid) so a retry
     * after a timeout can't create a second submission.
     *
     * Resolves to a discriminated result rather than throwing on invalid input:
     * a 422 carries one message per field, which the caller renders beside the
     * input it belongs to.
     */
    async submitForm(
      formId: string,
      input: {
        values: Record<string, unknown>;
        elapsedMs?: number;
        honeypot?: string;
        turnstileToken?: string;
        locale?: string;
        idempotencyKey?: string;
        /** The A/B versions this page showed (`applyExperiments` exposures):
         *  a conversion for experiments whose goal is "form". */
        experiments?: ExperimentExposure[];
        /**
         * The visitor's IP address, when you submit from a server. Without it
         * every visitor shares your server's address, so the CMS's per-IP
         * submit limit becomes one limit for the whole site. Sent as
         * X-Forwarded-For, which the CMS honours only from an address its
         * TRUST_PROXY setting trusts. Anything that isn't one address is dropped.
         */
        visitorIp?: string;
      },
    ): Promise<FormSubmitResult> {
      const url = `${base}/api/v1/delivery/forms/${encodeURIComponent(formId)}/submissions`;
      const headers: Record<string, string> = {
        authorization: `Bearer ${options.key}`,
        "content-type": "application/json",
        ...visitorAddressHeader(input.visitorIp),
      };
      if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey;
      const res = await doFetch(url, {
        ...options.fetchInit,
        method: "POST",
        headers: mergeHeaders(options.fetchInit?.headers, headers),
        body: JSON.stringify({
          values: input.values,
          elapsedMs: input.elapsedMs,
          honeypot: input.honeypot ?? "",
          turnstileToken: input.turnstileToken,
          locale: input.locale,
          experiments: input.experiments?.map((e) => ({ id: e.experimentId, arm: e.arm })),
        }),
      });
      if (!res.ok) {
        // One parse for both branches: a 422 is the per-field result ONLY when
        // it carries JSON — a proxy's HTML 422 is an error like any other.
        const body: unknown = await res.json().catch(() => null);
        const answer = isObject(body) ? body : {};
        if (res.status === 422 && body) return { ok: false, fields: isStringRecord(answer.fields) ? answer.fields : { _form: "The form could not be submitted." } };
        const said = typeof answer.message === "string" ? answer.message : "";
        throw new PaperboyError(res.status, said || `Form submission failed (${res.status})`, body);
      }
      const body: unknown = await res.json();
      if (!isFormReceipt(body)) throw new PaperboyError(res.status, `Form submission answered ${res.status} without a receipt`, body);
      return { ok: true, submissionId: body.submissionId, confirmation: body.confirmation };
    },

    /**
     * The site's redirect rules (GET /delivery/redirects). Apply them ONLY
     * where no published page answers — fetch the page first, and on a 404 run
     * `matchRedirect(manifest, path)`. Cache the manifest briefly (the server
     * sends max-age=60 and an ETag); pass `etagCache: true` to revalidate cheaply.
     */
    async redirects(): Promise<RedirectManifest> {
      const r = await request<RedirectManifest>("/redirects", {});
      return r.body ?? { version: 1, rules: [] };
    },

    /**
     * Report what this frontend saw: rule ids it applied (hit counts), paths
     * that answered 404 (the 404 log in Settings → Redirects), and A/B
     * exposures (from `applyExperiments`) and conversions (`goal`:
     * "event:<name>"; form goals count through `submitForm`). Call it
     * server-side with the PUBLIC key, fire-and-forget (e.g. a Worker's
     * `ctx.waitUntil`). Paths only — the query string is stripped server-side.
     */
    async reportTraffic(events: {
      redirectHits?: number[];
      notFound?: string[];
      exposures?: ExperimentExposure[];
      conversions?: Array<ExperimentExposure & { goal?: string }>;
    }): Promise<void> {
      const res = await doFetch(`${base}/api/v1/delivery/traffic`, {
        ...options.fetchInit,
        method: "POST",
        headers: mergeHeaders(options.fetchInit?.headers, { authorization: `Bearer ${options.key}`, "content-type": "application/json" }),
        body: JSON.stringify(events),
      });
      if (!res.ok) throw new PaperboyError(res.status, `Traffic report failed (${res.status})`);
    },

    mediaUrl,
    mediaSrcset,
  };
}

export type PaperboyClient = ReturnType<typeof createClient>;

/* =========================================================================
 * Redirects — the matcher a frontend runs against GET /delivery/redirects.
 * Mirrors @paperboy/shared's matchRedirect; client-redirects.test.ts pins the
 * two together (this package is published and has no dependencies).
 * ========================================================================= */

export interface RedirectManifestRule {
  id: number;
  /** Normalized source path: lowercase, no trailing slash. */
  from: string;
  /** "prefix" also matches everything under `from` and carries the rest over. */
  match: "exact" | "prefix";
  /** The live destination (path or absolute URL); null = 410 Gone. */
  to: string | null;
  status: 301 | 302 | 307 | 308 | 410;
  /** Append the request's query string to the destination. */
  keepQuery: boolean;
}

export interface RedirectManifest {
  version: 1;
  rules: RedirectManifestRule[];
}

export interface RedirectMatch {
  rule: RedirectManifestRule;
  status: RedirectManifestRule["status"];
  /** Where to send the visitor; null for 410 Gone. */
  location: string | null;
}

/** Decoded, lowercase, one leading slash, no trailing slash, no query — how sources are stored. */
export function normalizeRedirectPath(raw: string): string {
  let path = raw.split(/[?#]/)[0] ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    /* a malformed escape is matched as written */
  }
  path = `/${path}`.replace(/\/{2,}/g, "/").toLowerCase();
  return path.length > 1 ? trimTrailingSlashes(path) : path;
}

/**
 * The rule a request (path + optional query) hits, or null. Exact rules win,
 * then the longest prefix. Run it only after the CMS answered 404 for the
 * path, so a rule never hides a live page.
 */
/** Linear, unlike `replace(/\/+$/, "")` (quadratic on a long inner slash run). Mirrors @paperboy/shared. */
function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}

function findRule(rules: RedirectManifestRule[], path: string): { rule: RedirectManifestRule; suffix: string } | null {
  const exact = rules.find((rule) => rule.match === "exact" && rule.from === path);
  if (exact) return { rule: exact, suffix: "" };
  let hit: { rule: RedirectManifestRule; suffix: string } | null = null;
  for (const rule of rules) {
    if (rule.match !== "prefix") continue;
    const base = rule.from === "/" ? "" : rule.from;
    const matches = path === rule.from || path.startsWith(`${base}/`);
    if (matches && (!hit || rule.from.length > hit.rule.from.length)) hit = { rule, suffix: path.slice(base.length) };
  }
  return hit;
}

export function matchRedirect(manifest: RedirectManifest, requestPath: string): RedirectMatch | null {
  const [rawPath = "", ...q] = requestPath.split("?");
  const query = q.join("?").split("#")[0] ?? "";
  const path = normalizeRedirectPath(rawPath);
  const hit = findRule(manifest.rules, path);
  if (!hit) return null;
  const { rule, suffix } = hit;
  if (rule.to === null) return { rule, status: rule.status, location: null };
  let location = suffix && suffix !== "/" ? `${trimTrailingSlashes(rule.to)}${suffix}` : rule.to;
  // The suffix is decoded visitor input. Onto a root target it IS the location,
  // and "/\evil.example" or "/<tab>/evil.example" resolve to another host in a
  // browser. A relative location starts with exactly one slash.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(location)) location = `/${location.replace(/^[/\\\s]+/, "")}`;
  if (rule.keepQuery && query) location += `${location.includes("?") ? "&" : "?"}${query}`;
  return { rule, status: rule.status, location };
}

/* =========================================================================
 * Delivery-consumption render helpers — pure, DOM-free transforms for content
 * the Delivery API returns. Inlined here (not a separate module) so the package
 * stays single-file (client-address.ts apart): no other internal import to resolve, which keeps it consumable
 * from source (bundlers) AND as published ESM (Node) without extension hazards.
 * ========================================================================= */

interface RtNode {
  type?: string;
  text?: string;
  content?: RtNode[];
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

function rtEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Stringify a scalar attr; objects/arrays/null collapse to "" (never "[object Object]"). */
function rtScalar(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}

/** Safe schemes, same-document anchors and site-relative paths. A SINGLE leading
 *  slash: `//host/…` is protocol-relative, i.e. an off-site URL in disguise. */
function rtSafeHref(href: string): string {
  const h = (href || "").trim();
  return /^(https?:|mailto:|tel:|\/(?!\/)|#)/i.test(h) ? h : "#";
}

function rtApplyMarks(text: string, marks?: { type: string; attrs?: Record<string, unknown> }[]): string {
  let out = rtEsc(text);
  for (const m of marks ?? []) {
    switch (m.type) {
      case "bold":
        out = `<strong>${out}</strong>`;
        break;
      case "italic":
        out = `<em>${out}</em>`;
        break;
      case "strike":
        out = `<s>${out}</s>`;
        break;
      case "code":
        out = `<code>${out}</code>`;
        break;
      case "link": {
        const href = rtEsc(rtSafeHref(rtScalar(m.attrs?.href) || "#"));
        const blank = m.attrs?.target === "_blank" ? ' target="_blank" rel="noopener noreferrer"' : "";
        out = `<a href="${href}"${blank}>${out}</a>`;
        break;
      }
    }
  }
  return out;
}

const RT_WRAPPERS: ReadonlyMap<string | undefined, string> = new Map([
  ["paragraph", "p"],
  ["bulletList", "ul"],
  ["orderedList", "ol"],
  ["listItem", "li"],
  ["blockquote", "blockquote"],
]);

function rtHeadingTag(node: RtNode): string {
  const n = Math.round(Number(node.attrs?.level));
  const lvl = Number.isFinite(n) ? Math.min(Math.max(n, 1), 6) : 2; // non-numeric level → h2, never <hNaN>
  return `h${lvl}`;
}

function rtImage(node: RtNode): string {
  const src = rtScalar(node.attrs?.src).trim();
  if (!/^(https?:|\/(?!\/))/i.test(src)) return "";
  const alt = rtEsc(rtScalar(node.attrs?.alt));
  const width = Number(node.attrs?.width);
  const style = Number.isFinite(width) && width >= 10 && width <= 100 ? ` style="width:${Math.round(width)}%"` : "";
  return `<img src="${rtEsc(src)}" alt="${alt}" loading="lazy"${style}/>`;
}

function rtRenderNode(node: RtNode): string {
  if (node.type === "text") return rtApplyMarks(node.text ?? "", node.marks);
  const inner = (node.content ?? []).map(rtRenderNode).join("");
  const tag = node.type === "heading" ? rtHeadingTag(node) : RT_WRAPPERS.get(node.type);
  if (tag) return `<${tag}>${inner}</${tag}>`;
  switch (node.type) {
    case "codeBlock":
      return `<pre><code>${inner}</code></pre>`;
    case "image":
      return rtImage(node);
    case "horizontalRule":
      return "<hr/>";
    case "hardBreak":
      return "<br/>";
    default:
      return inner;
  }
}

/**
 * Render a Paperboy richtext value (TipTap JSON doc) to a SANITISED HTML string:
 * text is escaped, link/image URLs are restricted to safe schemes — safe to
 * inject with `innerHTML` / `set:html`. (Frameworks that render to nodes rather
 * than an HTML string should walk the doc themselves.)
 */
export function renderRichText(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  return rtRenderNode(doc);
}

/** True if a value looks like a richtext document (vs a plain string/markdown). */
export function isRichTextDoc(v: unknown): boolean {
  return isObject(v) && (v.type === "doc" || Array.isArray(v.content));
}

/** A block as the Delivery API serializes it inside a content area. */
export interface AreaBlock {
  blockType: string;
  display?: string;
  shared?: boolean;
  /** Inline block field values. */
  data?: Record<string, unknown>;
  /** Public field name → declared type for an INLINE block (mirrors the
   *  top-level item's `fieldTypes`); absent on shared-block entries (read the
   *  resolved page/block's own `fieldTypes` via `content`). */
  fieldTypes?: Record<string, string>;
  /** Shared block / referenced page (resolved at populate >= 1). */
  content?: {
    documentId?: string;
    /** Content type name — how a renderer tells a Form from a teaser. */
    type?: string;
    kind?: string;
    name?: string;
    urlPath?: string | null;
    data?: Record<string, unknown>;
    fieldTypes?: Record<string, string>;
    /** Present when the referenced document is a Form. */
    form?: FormSpec;
  };
}

/** A block's field values: inline blocks carry `data`, shared blocks `content.data`. */
export function blockData(b: AreaBlock): Record<string, unknown> {
  return (b.shared ? b.content?.data : b.data) ?? {};
}

/** How a field's value should be rendered, decided from its DECLARED schema
 *  type (`fieldTypes[name]`) — not by sniffing the value's shape, which can't
 *  tell an empty richtext from an empty string. "richtext" → render the TipTap
 *  doc as HTML; "markdown" → run a markdown renderer; "text" → plain text;
 *  "other" → not free-text (image/reference/boolean/contentArea/…). */
export type FieldRenderKind = "richtext" | "markdown" | "text" | "other";
export function renderKind(fieldType: string | undefined): FieldRenderKind {
  switch (fieldType) {
    case "richtext":
      return "richtext";
    case "markdown":
      return "markdown";
    case "text":
      return "text";
    default:
      return "other";
  }
}

const isAreaValue = (v: unknown): v is AreaBlock[] => Array.isArray(v);

const looksLikeArea = (field: string, blocks: AreaBlock[]): boolean =>
  blocks.length > 0 ? blocks.every((b) => isObject(b) && "blockType" in b) : /area$/i.test(field);

/**
 * Every content-area field on a delivered item's `data`, keyed by field name.
 *
 * PASS `fieldTypes` (delivered alongside `data` on every item). It is the declared
 * type per public field, and switching on the schema instead of sniffing values is
 * exactly what it exists for: detection is then exact for areas named anything, and
 * an area that is currently EMPTY is still an area.
 *
 * Omitting it falls back to a value-shape heuristic, kept only so already-deployed
 * frontends don't break. The heuristic cannot see an empty area unless the field is
 * conventionally named (`…Area`) — an empty `sections: []` is shape-identical to an
 * empty `tags: []` — so a page whose areas are all empty renders no drop zones and
 * cannot be composed by on-page drag-and-drop.
 */
export function contentAreas(
  data: Record<string, unknown>,
  fieldTypes?: Record<string, string>,
): { field: string; blocks: AreaBlock[] }[] {
  const areas: { field: string; blocks: AreaBlock[] }[] = [];
  for (const [field, value] of Object.entries(data)) {
    if (!isAreaValue(value)) continue;
    if (fieldTypes ? fieldTypes[field] === "contentArea" : looksLikeArea(field, value)) areas.push({ field, blocks: value });
  }
  return areas;
}

/**
 * The drop-zone attribute a content-area element must carry so the Paperboy
 * preview bridge can target it when a shared block / page is dragged onto the
 * page. The attribute VALUE is the field name — the bridge posts it back to
 * the editor as `paperboy:drop {field}`, which maps the drop to the form
 * field. Spread it instead of hand-writing the attribute: a wrong value (e.g.
 * a literal "true") makes every drop fail silently because the editor looks
 * up a field by that name. Outside preview it returns {} so public pages stay
 * marker-free:
 *
 *   <div {...pbAreaAttrs(area.field, preview)}>{area.blocks.map(...)}</div>
 */
export function pbAreaAttrs(field: string, preview: boolean): { "data-pb-area"?: string } {
  return preview ? { "data-pb-area": field } : {};
}
