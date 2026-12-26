import { visitorAddressHeader } from "./client-address.js";

export interface DeliverySeo {
  title: string;
  description: string | null;
  canonicalPath: string | null;
  robots: string;
  og: {
    title: string;
    description: string | null;
    type: string;
    image: { url: string; alt: string } | null;
    siteName: string | null;
  };
  twitter: { card: string };
  jsonLd: Record<string, unknown>;
  jsonLdParts?: Array<Record<string, unknown>>;
  breadcrumb: Array<{ name: string; urlPath: string | null }>;
}

export interface DeliveryContent {
  documentId: string;
  type: string;
  kind: "page" | "block" | "global";
  locale: string;
  name: string;
  slug: string | null;
  urlPath: string | null;
  cv: number;
  data: Record<string, unknown>;
  fieldTypes: Record<string, string>;
  form?: FormSpec;
  seo: DeliverySeo | null;
  jsonLd?: Record<string, unknown>;
  experiments?: DeliveryExperiment[];
}

export interface DeliveryExperiment {
  id: number;
  area: string;
  goal: string;
  status?: "draft" | "running" | "paused" | "ended";
  arms: Array<{ key: "a" | "b" | "c" | "d"; weight: number; blocks?: unknown[] }>;
}

export interface ExperimentExposure {
  experimentId: number;
  arm: "a" | "b" | "c" | "d";
}

// Why: This must stay identical to the hash in @paperboy/shared, or visitors get another version than the CMS expects.
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Why: No key means version A for robots too; choosing by user agent would be cloaking.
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
    if (!pick && opts.visitorKey && (e.status === undefined || e.status === "running")) exposures.push({ experimentId: e.id, arm: arm.key });
  }
  return { item: { ...item, data }, exposures };
}

export interface FormField {
  kind: "text" | "email" | "textarea" | "number" | "date" | "select" | "radio" | "checkbox" | "consent" | "static";
  name: string;
  label: string;
  required: boolean;
  helpText?: string;
  placeholder?: string;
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

export interface FormSpec {
  title: string;
  intro?: unknown;
  fields: FormField[];
  submitLabel: string;
  confirmation: "message" | "redirect";
  confirmationText?: unknown;
  redirectTo?: { href: string; text?: string } | null;
  turnstile: boolean;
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

export function formOf(content: { form?: FormSpec } | null | undefined): FormSpec | null {
  return content?.form ?? null;
}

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

export function honeypotAttrs(spec: FormSpec): {
  name: string;
  wrapperStyle: string;
  input: Record<string, string | number | boolean>;
} {
  return {
    name: spec.honeypotField,
    wrapperStyle: "position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden",
    // Why: Chrome offers every control that isn't readonly or disabled to WebMCP agents, and a filled honeypot drops a real enquiry as spam.
    input: { name: spec.honeypotField, type: "text", tabIndex: -1, autoComplete: "off", "aria-hidden": "true", readOnly: true },
  };
}

// Why: toolautosubmit is left out on purpose, so that the visitor still presses Send.
export function formToolAttrs(spec: FormSpec): { toolname: string; tooldescription: string } {
  const title = spec.title.trim() || "Form";
  const toolname = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 128) || "form";
  const intro = (typeof spec.intro === "string" ? spec.intro : rtPlainText(spec.intro)).trim();
  return { toolname, tooldescription: intro ? `${title}: ${intro}` : `Fill in the "${title}" form` };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function rtPlainText(v: unknown): string {
  if (!isObject(v)) return "";
  if (typeof v.text === "string") return v.text;
  const children: unknown[] = Array.isArray(v.content) ? v.content : [];
  return children.map(rtPlainText).filter(Boolean).join(v.type === "paragraph" ? "" : " ");
}

export interface PaperboyClientOptions {
  baseUrl: string;
  key: string;
  fetch?: typeof fetch;
  fetchInit?: RequestInit;
  etagCache?: boolean;
}

export type Delivered<TData = Record<string, unknown>> = Omit<DeliveryContent, "data"> & { data: TData };

export interface GetOptions {
  locale?: string;
  populate?: number;
}

export interface ListOptions extends GetOptions {
  parentId?: string;
  limit?: number;
  offset?: number;
  sort?: string;
  filter?: Record<string, string>;
}

export interface SearchOptions {
  type?: string;
  locale?: string;
  limit?: number;
}

export interface MediaOptions {
  w?: number;
  format?: "webp" | "avif" | "jpeg" | "png";
  q?: number;
}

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

export function mediaUrl(url: string, opts: MediaOptions = {}): string {
  if (!url || !url.includes("/api/v1/media/")) return url;
  const params = new URLSearchParams();
  if (opts.w != null) params.set("w", String(opts.w));
  if (opts.format) params.set("format", opts.format);
  if (opts.q != null) params.set("q", String(opts.q));
  const qs = params.toString();
  return qs ? `${url}${url.includes("?") ? "&" : "?"}${qs}` : url;
}

export function mediaSrcset(url: string, widths: number[] = [320, 640, 1024, 1600], format: MediaOptions["format"] = "webp"): string {
  if (!url || !url.includes("/api/v1/media/")) return "";
  return widths.map((w) => `${mediaUrl(url, { w, format })} ${w}w`).join(", ");
}

const ETAG_CACHE_MAX = 500;

// Why: Spreading a Headers instance or an array of entries gives an empty object or numeric keys, which loses the headers.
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
    // Why: An error body is not always JSON.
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
      // Why: An empty data filter is a real filter in the API, and dropping it would silently widen the result.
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
      // Why: A Map keeps insertion order, so deleting before setting moves the entry to the newest end.
      etags.delete(url);
      etags.set(url, { etag, body });
      const oldest = etags.keys().next();
      if (etags.size > ETAG_CACHE_MAX && !oldest.done) etags.delete(oldest.value);
    }
    return { status: res.status, body };
  }

  return {
    async getById<TData = Record<string, unknown>>(documentId: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>(`/content/${encodeURIComponent(documentId)}`, { locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    async getBySlug<TData = Record<string, unknown>>(slug: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/content/by-slug", { slug, locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    async getByPath<TData = Record<string, unknown>>(path: string, opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/content/by-path", { path, locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    async startPage<TData = Record<string, unknown>>(opts: GetOptions = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>("/start", { locale: opts.locale, populate: opts.populate });
      return r.body;
    },

    async global<TData = Record<string, unknown>>(type: string, opts: Pick<GetOptions, "locale"> = {}): Promise<Delivered<TData> | null> {
      const r = await request<Delivered<TData>>(`/globals/${encodeURIComponent(type)}`, { locale: opts.locale });
      return r.body;
    },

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

    async search<TData = Record<string, unknown>>(query: string, opts: SearchOptions = {}): Promise<{ items: Delivered<TData>[]; total: number }> {
      const r = await request<{ items: Delivered<TData>[]; total: number }>("/search", { q: query, type: opts.type, locale: opts.locale, limit: opts.limit });
      return r.body ?? { items: [], total: 0 };
    },

    async submitForm(
      formId: string,
      input: {
        values: Record<string, unknown>;
        elapsedMs?: number;
        honeypot?: string;
        turnstileToken?: string;
        locale?: string;
        idempotencyKey?: string;
        experiments?: ExperimentExposure[];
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
        // Why: A proxy can answer 422 with HTML, which is a transport error and not a field result.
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

    async redirects(): Promise<RedirectManifest> {
      const r = await request<RedirectManifest>("/redirects", {});
      return r.body ?? { version: 1, rules: [] };
    },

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

export interface RedirectManifestRule {
  id: number;
  from: string;
  match: "exact" | "prefix";
  to: string | null;
  status: 301 | 302 | 307 | 308 | 410;
  keepQuery: boolean;
}

export interface RedirectManifest {
  version: 1;
  rules: RedirectManifestRule[];
}

export interface RedirectMatch {
  rule: RedirectManifestRule;
  status: RedirectManifestRule["status"];
  location: string | null;
}

export function normalizeRedirectPath(raw: string): string {
  let path = raw.split(/[?#]/)[0] ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    // Why: A malformed escape is matched as it was written.
  }
  path = `/${path}`.replace(/\/{2,}/g, "/").toLowerCase();
  return path.length > 1 ? trimTrailingSlashes(path) : path;
}

// Why: A regex like /\/+$/ takes quadratic time on a long run of slashes, so a crafted path could stall the frontend.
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
  // Why: The suffix is visitor input, and browsers read "/\evil.example" as another host, so exactly one slash may lead.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(location)) location = `/${location.replace(/^[/\\\s]+/, "")}`;
  if (rule.keepQuery && query) location += `${location.includes("?") ? "&" : "?"}${query}`;
  return { rule, status: rule.status, location };
}

// Why: These helpers stay in this file because internal imports risk extension problems between source bundling and published ESM.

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

function rtScalar(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}

// Why: A path starting with // is an off-site URL, so only a single leading slash is safe.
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
  const lvl = Number.isFinite(n) ? Math.min(Math.max(n, 1), 6) : 2;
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

export function renderRichText(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  return rtRenderNode(doc);
}

export function isRichTextDoc(v: unknown): boolean {
  return isObject(v) && (v.type === "doc" || Array.isArray(v.content));
}

export interface AreaBlock {
  blockType: string;
  display?: string;
  shared?: boolean;
  data?: Record<string, unknown>;
  fieldTypes?: Record<string, string>;
  content?: {
    documentId?: string;
    type?: string;
    kind?: string;
    name?: string;
    urlPath?: string | null;
    data?: Record<string, unknown>;
    fieldTypes?: Record<string, string>;
    form?: FormSpec;
  };
}

export function blockData(b: AreaBlock): Record<string, unknown> {
  return (b.shared ? b.content?.data : b.data) ?? {};
}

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

// Why: Without fieldTypes, an empty area looks like an empty list; the guess remains only for frontends already deployed.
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

export function pbAreaAttrs(field: string, preview: boolean): { "data-pb-area"?: string } {
  return preview ? { "data-pb-area": field } : {};
}
