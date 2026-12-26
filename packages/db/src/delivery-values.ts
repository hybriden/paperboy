import { type ContentTypeDef, isSafeUrl, SCHEMA_LIST_PROPS, SEO_CONVENTION, tiptapToPlainText } from "@paperboy/shared";
import { absoluteAssetUrl } from "./assets.js";
import { isRecord } from "./narrow.js";

/** Absolutize the src of every image node in a TipTap doc (non-mutating). */
export function absolutizeRichTextImages(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(absolutizeRichTextImages);
  if (!isRecord(node)) return node;
  const o = node;
  let next = o;
  if (o.type === "image" && isRecord(o.attrs)) {
    const { attrs } = o;
    if (typeof attrs.src === "string" && attrs.src) {
      next = { ...o, attrs: { ...attrs, src: absoluteAssetUrl(attrs.src) } };
    }
  }
  if (Array.isArray(next.content)) {
    const content = next.content.map(absolutizeRichTextImages);
    next = next === o ? { ...o, content } : { ...next, content };
  }
  return next;
}

/** The top-level TipTap doc shape every richtext write is normalized to (see
 *  RichTextDoc in packages/shared). An ARRAY is not one: after a contentArea →
 *  richtext retype the stored block array reached the richtext branch, and
 *  absolutizeRichTextImages mapped it element-wise straight into the output. */
export function isRichTextDoc(v: unknown): boolean {
  return isRecord(v) && v.type === "doc";
}

/** True for a value a scalar field legitimately stores: a primitive, null, or an
 *  array of primitives (a multi-select). Objects and arrays-of-objects are not —
 *  those only reach sanitize's final branch when a field was retyped, and must
 *  never be emitted raw. */
export function isScalarOrScalarArray(v: unknown): boolean {
  const scalar = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);
  return scalar(v) || (Array.isArray(v) && v.every(scalar));
}

/** The sanitized value of the field carrying a given seoRole (or undefined). */
function roleValue(def: ContentTypeDef, role: string, data: Record<string, unknown>): unknown {
  const f = def.fields.find((x) => x.seoRole === role);
  return f ? data[f.name] : undefined;
}

// SEO_CONVENTION (the conventional-name safety net when a type hasn't tagged a
// field with an explicit seoRole) lives in @paperboy/shared, shared with the
// type editor's coverage check so the two can't drift. Explicit seoRole /
// metaTitle / ogImage always win over it.
/** First conventionally-named field whose sanitized value passes `usable`. */
function conventionValue(
  def: ContentTypeDef,
  role: string,
  data: Record<string, unknown>,
  usable: (v: unknown) => boolean,
): unknown {
  const names = SEO_CONVENTION[role] ?? [];
  for (const f of def.fields) {
    if (names.includes(f.name.toLowerCase()) && usable(data[f.name])) return data[f.name];
  }
  return undefined;
}
/** role value, else conventional-name value, validated by `usable`. */
export function roleOrConvention(
  def: ContentTypeDef,
  role: string,
  data: Record<string, unknown>,
  usable: (v: unknown) => boolean,
): unknown {
  const r = roleValue(def, role, data);
  if (usable(r)) return r;
  return conventionValue(def, role, data, usable);
}
export function asText(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}
/**
 * A schemaProp field's value as JSON-LD: strings/numbers/booleans pass; a
 * sanitized image ({url,…}) or link ({href,…}) collapses to its URL; a
 * richtext doc becomes its plain text (an Answer's text, say). A list-valued
 * property (SCHEMA_LIST_PROPS) splits text into one entry per line or comma.
 * Other structural values have no sane JSON-LD form and are skipped.
 */
export function schemaPropValue(v: unknown, prop: string): string | number | boolean | string[] | undefined {
  if (typeof v === "string" && SCHEMA_LIST_PROPS.has(prop)) {
    const items = v.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    return items.length ? items : undefined;
  }
  if (typeof v === "string") return v.trim() ? v : undefined;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (isRichTextDoc(v)) return tiptapToPlainText(v) || undefined;
  if (isRecord(v)) {
    if (typeof v.url === "string" && v.url) return v.url;
    if (typeof v.href === "string" && v.href) return v.href;
  }
  return undefined;
}

export type SchemaNode = Record<string, unknown>;

export const isStr = (v: unknown) => typeof v === "string" && v.trim().length > 0;
export const isImg = (v: unknown) => asImage(v) != null;

/** An image field is sanitized to {url, alt, …}; normalize to {url, alt}. */
export function asImage(v: unknown): { url: string; alt: string } | null {
  if (!isRecord(v) || typeof v.url !== "string") return null;
  return { url: v.url, alt: typeof v.alt === "string" ? v.alt : "" };
}

export function canonicalPathOf(data: Record<string, unknown>, urlPath: string | null): string | null {
  // The frontend renders this into <link rel="canonical">, so only an absolute
  // http(s) URL or a root-relative path may replace the page's own path.
  const canonicalField = asText(data.canonicalUrl);
  return canonicalField && isSafeUrl(canonicalField) && /^(https?:\/\/|\/)/i.test(canonicalField) ? canonicalField : urlPath;
}

export function schemaTypeOf(def: ContentTypeDef): string {
  // schema.org @type: explicit schemaType, else derived from the type's shape.
  if (def.schemaType) return def.schemaType;
  if (def.fields.some((f) => f.name === "listedType")) return "CollectionPage";
  return def.fields.some((f) => f.seoRole === "datePublished") ? "Article" : "WebPage";
}
