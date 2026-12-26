import { type BlockTypeResolver, type ContentTypeDef, type FieldDef, LinkValue, MAX_INLINE_DEPTH, slugifyValue } from "./content-types.js";
import { sanitizeRichTextDoc } from "./richtext.js";
import { looksLikeTiptapDoc, markdownToTiptapDoc, tiptapToMarkdown, tiptapToPlainText } from "./richtext-markdown.js";
import { isRecord } from "./values.js";

const LOCALE_KEY = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
// Why: These look like locale codes, and unwrapping {url: "/x.png"} as a locale map stored a bogus asset id.
const NOT_LOCALE_KEYS = new Set(["url", "uri", "src", "alt", "ref", "rel", "img", "tag", "val", "raw"]);

const TEXT_CARRIER_KEYS = new Set(["text", "value", "raw", "content", "markdown"]);
const LINK_KEYS = Object.keys(LinkValue.shape);
function hasLinkKey(value: unknown): boolean {
  return isRecord(value) && LINK_KEYS.some((k) => k in value);
}
function unwrapTextCarrier(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if ("type" in value && typeof value.type !== "string") return value;
  const [carrier, ...others] = Object.keys(value).filter((k) => k !== "type");
  if (carrier === undefined || others.length > 0) return value;
  const inner = value[carrier];
  return TEXT_CARRIER_KEYS.has(carrier) && typeof inner === "string" ? inner : value;
}

function unwrapSelfKey(fieldName: string, value: unknown): unknown {
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === fieldName ? value[fieldName] : value;
}

function unwrapLocaleMap(value: unknown, locale: string | undefined, knownLocales: readonly string[] | undefined): unknown {
  const isLocaleKey = (k: string): boolean => (knownLocales ? knownLocales.includes(k) : LOCALE_KEY.test(k) && !NOT_LOCALE_KEYS.has(k));
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 0 || !keys.every(isLocaleKey)) return value;
  let picked: unknown;
  if (locale && locale in value) picked = value[locale];
  else if (keys.length === 1) [picked] = Object.values(value);
  return picked === undefined ? value : picked;
}

function coerceSelect(f: FieldDef, value: unknown): unknown {
  const v = unwrapTextCarrier(value);
  if (!f.slugifyValues) return v;
  const tags: unknown = f.multiple && typeof v === "string" ? v.split(",") : v;
  if (Array.isArray(tags)) {
    const slugs = tags
      .map((x: unknown) => (typeof x === "string" || typeof x === "number" ? slugifyValue(String(x)) : x))
      .filter((x) => x !== "");
    return [...new Set(slugs)];
  }
  return typeof tags === "string" ? slugifyValue(tags) : tags;
}

function coerceAssetId(value: unknown): unknown {
  const unwrapped = unwrapTextCarrier(value);
  const id = isRecord(unwrapped) ? unwrapped.documentId : undefined;
  const v = typeof id === "string" && id ? id : unwrapped;
  // Why: An empty string is a cleared input, and storing it would keep an empty asset id with a success response.
  return v === "" ? null : v;
}

function coerceLink(value: unknown): unknown {
  const unwrapped = hasLinkKey(value) ? value : unwrapTextCarrier(value);
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    return trimmed === "" ? null : { href: trimmed };
  }
  if (!isRecord(unwrapped)) return unwrapped;
  const link = { ...unwrapped };
  if (typeof link.url === "string" && typeof link.href !== "string") {
    link.href = link.url;
    delete link.url;
  }
  // Why: A resolved link that is read and written back carries both, and its href may be stale.
  if (typeof link.documentId === "string" && link.documentId) link.href = "";
  return link;
}

export function coerceFieldValue(f: FieldDef, value: unknown, locale?: string, knownLocales?: readonly string[]): unknown {
  if (value == null) return value;
  const inner = unwrapLocaleMap(unwrapSelfKey(f.name, value), locale, knownLocales);
  switch (f.type) {
    case "text": {
      const v = unwrapTextCarrier(inner);
      return looksLikeTiptapDoc(v) ? tiptapToPlainText(v) : v;
    }
    case "markdown": {
      const v = unwrapTextCarrier(inner);
      return looksLikeTiptapDoc(v) ? tiptapToMarkdown(v) : v;
    }
    case "richtext": {
      const doc = typeof inner === "string" ? markdownToTiptapDoc(inner) : inner;
      return looksLikeTiptapDoc(doc) ? sanitizeRichTextDoc(doc) : doc;
    }
    case "contentArea":
      return isRecord(inner) && "blockType" in inner ? [inner] : inner;
    case "select":
      return coerceSelect(f, inner);
    case "datetime":
      return unwrapTextCarrier(inner);
    case "image":
    case "media":
      return coerceAssetId(inner);
    case "link":
      return coerceLink(inner);
    default:
      return inner;
  }
}

interface CoerceScope {
  locale: string | undefined;
  blockTypes: BlockTypeResolver | undefined;
  knownLocales: readonly string[] | undefined;
}

function coerceInlineBlock(value: unknown, scope: CoerceScope, depth: number): unknown {
  if (!isRecord(value) || !isRecord(value.inline)) return value;
  const def = typeof value.blockType === "string" ? scope.blockTypes?.(value.blockType) : undefined;
  if (!def) return value;
  return { ...value, inline: coerceDataAtDepth(def, value.inline, scope, depth) };
}

function coerceDataAtDepth(type: ContentTypeDef, data: Record<string, unknown>, scope: CoerceScope, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const f of type.fields) {
    if (!(f.name in out)) continue;
    const coerced = coerceFieldValue(f, out[f.name], scope.locale, scope.knownLocales);
    out[f.name] = coerced;
    if (f.type === "contentArea" && scope.blockTypes && depth < MAX_INLINE_DEPTH && Array.isArray(coerced)) {
      out[f.name] = coerced.map((b: unknown) => coerceInlineBlock(b, scope, depth + 1));
    }
  }
  return out;
}

export function coerceData(
  type: ContentTypeDef,
  data: Record<string, unknown>,
  locale?: string,
  blockTypes?: BlockTypeResolver,
  knownLocales?: readonly string[],
): Record<string, unknown> {
  return coerceDataAtDepth(type, data, { locale, blockTypes, knownLocales }, 0);
}
