import { type BlockTypeResolver, type ContentTypeDef, type FieldDef, LinkValue, MAX_INLINE_DEPTH, slugifyValue } from "./content-types.js";
import { sanitizeRichTextDoc } from "./richtext.js";
import { looksLikeTiptapDoc, markdownToTiptapDoc, tiptapToMarkdown, tiptapToPlainText } from "./richtext-markdown.js";
import { isRecord } from "./values.js";

/** Looks like a BCP-47-ish locale code ("en", "nb", "en-US", "nb-NO"). */
const LOCALE_KEY = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
/**
 * Short keys that MATCH the locale regex but are payload vocabulary, never
 * locales. Without this, {url: "/x.png"} on an image field was locale-unwrapped
 * into a bare string that persisted as a (bogus) documentId — found by the
 * property suite; real garbage-in-success-out.
 */
const NOT_LOCALE_KEYS = new Set(["url", "uri", "src", "alt", "ref", "rel", "img", "tag", "val", "raw"]);

/**
 * Single-key wrapper objects agents invent around a plain string. Observed
 * verbatim in a 2026-06-04 production run (three rejects in a row):
 * {type:'text', text:'X'} → {text:'X'} → {raw:'X'}. The inner string is
 * unambiguous — unwrap it. Only an optional `type` tag (string) may accompany
 * the single carrier key; anything else is NOT meaning-preserving and falls
 * through to the validation error.
 */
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
  // Locale-map unwrap: {en: "..."} (agents copy the localized mental model into
  // the value). Unambiguous when every key IS one of the instance's locales; the
  // shape heuristic is only for callers with no locale list — it cannot tell
  // {id: "abc"} from {en: "abc"}, and `no` is a real locale, so no denylist can.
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
  // Same carrier family on scalar fields — a real agent sent
  // {type:'select', value:'article'} / {type:'datetime', value:'…Z'} and
  // looped 8× on the reject (2026-06-07 13:0x run).
  const v = unwrapTextCarrier(value);
  if (!f.slugifyValues) return v;
  // Tag-style normalization (opt-in on the field): every surface writes the
  // same canonical slug, so "AI"/"ai"/"llama.cpp" can't fragment. A COMMA
  // string on a multiple field is the legacy/agent spelling of the array
  // ("ai, llama.cpp") — split it; slugs can never contain commas, so this
  // is unambiguous here (and only here: genuine option lists keep commas).
  const tags: unknown = f.multiple && typeof v === "string" ? v.split(",") : v;
  if (Array.isArray(tags)) {
    // A number is a tag too (2024 → "2024"). Anything else non-string stays
    // put for validation to reject — dropping it would be a silent data loss.
    const slugs = tags
      .map((x: unknown) => (typeof x === "string" || typeof x === "number" ? slugifyValue(String(x)) : x))
      .filter((x) => x !== "");
    return [...new Set(slugs)];
  }
  return typeof tags === "string" ? slugifyValue(tags) : tags;
}

function coerceAssetId(value: unknown): unknown {
  // {type:'image', value:'<assetId>'} — same run, same carrier family.
  const unwrapped = unwrapTextCarrier(value);
  // Agents also copy the RESOLVED read shape ({documentId, url, alt}) back
  // into a write — the write format is the asset documentId string.
  const id = isRecord(unwrapped) ? unwrapped.documentId : undefined;
  const v = typeof id === "string" && id ? id : unwrapped;
  // "" is the cleared-input / failed-template artifact, never a reference —
  // normalize to null ("no image") instead of persisting an empty pseudo-id
  // with a success response (Harmonix 2026-06-12).
  return v === "" ? null : v;
}

function coerceLink(value: unknown): unknown {
  // A bare string is the destination. This is what makes retyping a
  // URL-shaped TEXT field to `link` safe: the stored strings coerce on the
  // next write instead of failing validation, and an agent that sends
  // "https://…" for a link field gets the obvious meaning rather than a
  // rejection. Meaning-preserving, so it belongs here (rule #3).
  //
  // An object that already carries a LinkValue key ({text:"Read more"}) IS a
  // partial link — `text` is its label, not a carrier for the destination.
  const unwrapped = hasLinkKey(value) ? value : unwrapTextCarrier(value);
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    return trimmed === "" ? null : { href: trimmed };
  }
  if (!isRecord(unwrapped)) return unwrapped;
  const link = { ...unwrapped };
  // `url` is the name every other system uses for this key (and what
  // agents reach for); accept it rather than dropping the destination.
  if (typeof link.url === "string" && typeof link.href !== "string") {
    link.href = link.url;
    delete link.url;
  }
  // A resolved internal link read back into a write carries both; the
  // documentId is the authority, so don't let a stale href override it.
  if (typeof link.documentId === "string" && link.documentId) link.href = "";
  return link;
}

/**
 * Be liberal in what we accept (Postel's law) for the field-shape mistakes an
 * LLM agent reliably makes — coerced BEFORE validation. Conservative: only
 * unambiguous fixes; genuinely broken input still falls through to the helpful
 * validation error rather than being silently mangled.
 *  - any field wrapped as { <fieldName>: inner }  → inner  (self-keyed wrap)
 *  - any field wrapped as { <locale>: inner }     → inner  (locale-map wrap —
 *    the locale is selected by the request's locale param, never by the value;
 *    a real MCP agent burned 12 attempts on this one)
 *  - text/markdown/select/datetime/image given a single-key carrier → the
 *    inner string ({text}, {type:'text',text}, {value}, {type:'select',value},
 *    {raw}, {content}, {markdown})
 *  - text given a TipTap doc                      → plain text (blocks separated)
 *  - markdown given a TipTap doc                  → real Markdown (structure kept)
 *  - richtext given a plain string                → wrapped into a doc
 *  - richtext docs outside the editor schema      → normalized (see sanitizeRichTextDoc)
 *  - contentArea given a single block object      → wrapped in an array
 *  - image/media given a resolved asset object    → its documentId string
 */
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
      // Structure-preserving: headings/lists/marks become Markdown syntax.
      return looksLikeTiptapDoc(v) ? tiptapToMarkdown(v) : v;
    }
    case "richtext": {
      // A string is Markdown (agents send set_field strings) — parse its
      // structure into TipTap, don't wrap it as literal plaintext.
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

/**
 * Coerce one inline block's data with its OWN type definition. Only `inline` is
 * touched; the envelope (key/blockType/display/shared/ref) is structural and passes
 * through untouched. An unknown blockType is left alone rather than guessed at —
 * coercing against the wrong schema would be exactly the meaning-destroying
 * transform rule #1 forbids.
 */
interface CoerceScope {
  locale: string | undefined;
  blockTypes: BlockTypeResolver | undefined;
  /** The instance's locale codes; without them the locale-map unwrap falls back to a key-shape heuristic. */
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
    // Recurse into content areas so the chokepoint covers the WHOLE document, not
    // just its first level. Without this, a block's richtext field kept raw
    // Markdown (persisted, 200 OK, then rendered blank) while the identical
    // top-level field was correctly parsed — see shared-coerce-blocks.test.ts.
    if (f.type === "contentArea" && scope.blockTypes && depth < MAX_INLINE_DEPTH && Array.isArray(coerced)) {
      out[f.name] = coerced.map((b: unknown) => coerceInlineBlock(b, scope, depth + 1));
    }
  }
  return out;
}

/**
 * The tolerant-coercion chokepoint (agent-API rule #3): every write path funnels
 * through here so an agent mistake is absorbed in ONE place, or rejected.
 *
 * Pass `blockTypes` to also coerce content-area INLINE block data, and
 * `knownLocales` so only a REAL locale key is unwrapped. Both are optional only
 * so pure callers keep compiling; every real write path should supply both.
 */
export function coerceData(
  type: ContentTypeDef,
  data: Record<string, unknown>,
  locale?: string,
  blockTypes?: BlockTypeResolver,
  knownLocales?: readonly string[],
): Record<string, unknown> {
  return coerceDataAtDepth(type, data, { locale, blockTypes, knownLocales }, 0);
}
