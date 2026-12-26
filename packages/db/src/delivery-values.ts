import { type ContentTypeDef, isSafeUrl, SCHEMA_LIST_PROPS, SEO_CONVENTION, tiptapToPlainText } from "@paperboy/shared";
import { absoluteAssetUrl } from "./assets.js";
import { isRecord } from "./narrow.js";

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

export function isRichTextDoc(v: unknown): boolean {
  return isRecord(v) && v.type === "doc";
}

export function isScalarOrScalarArray(v: unknown): boolean {
  const scalar = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);
  return scalar(v) || (Array.isArray(v) && v.every(scalar));
}

function roleValue(def: ContentTypeDef, role: string, data: Record<string, unknown>): unknown {
  const f = def.fields.find((x) => x.seoRole === role);
  return f ? data[f.name] : undefined;
}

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

export function asImage(v: unknown): { url: string; alt: string } | null {
  if (!isRecord(v) || typeof v.url !== "string") return null;
  return { url: v.url, alt: typeof v.alt === "string" ? v.alt : "" };
}

export function canonicalPathOf(data: Record<string, unknown>, urlPath: string | null): string | null {
  // Why: Frontends render this as the canonical link, so only an absolute http(s) URL or a root-relative path may pass.
  const canonicalField = asText(data.canonicalUrl);
  return canonicalField && isSafeUrl(canonicalField) && /^(https?:\/\/|\/)/i.test(canonicalField) ? canonicalField : urlPath;
}

export function schemaTypeOf(def: ContentTypeDef): string {
  if (def.schemaType) return def.schemaType;
  if (def.fields.some((f) => f.name === "listedType")) return "CollectionPage";
  return def.fields.some((f) => f.seoRole === "datePublished") ? "Article" : "WebPage";
}
