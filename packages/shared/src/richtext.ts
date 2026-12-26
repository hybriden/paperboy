import { isSafeUrl } from "./url.js";
import { isRecord } from "./values.js";

/* ---------------------- richtext (TipTap) sanitization -------------------- */
// The admin RichTextEditor is StarterKit (heading 2/3) + Link. ProseMirror
// hard-rejects ANY doc containing a node/mark type outside that schema, an
// empty text node, or content violating a node's content model — and TipTap
// then falls back to an EMPTY editor: one bad node blanks the whole document
// in the admin while delivery still renders it (and the next save from that
// editor would wipe the field). Agent-written docs reliably contain such nodes
// ({type:"separator"}, {text:""}, snake_case PM names), so every richtext
// write is normalized to the editor's schema here. Real incidents: an MCP
// write with `{"text":""}` and another with `{"type":"separator"}` each
// blanked the editor for the whole page.
const RICHTEXT_NODES = new Set([
  "doc", "paragraph", "text", "heading", "blockquote", "bulletList",
  "orderedList", "listItem", "codeBlock", "horizontalRule", "hardBreak",
  "image", // block-level <img> (drag a media asset into the editor)
]);
const RICHTEXT_MARKS = new Set(["bold", "italic", "strike", "code", "underline", "link"]);
// Unknown-but-unambiguous spellings agents produce → the canonical type.
const NODE_ALIASES: Record<string, string> = {
  separator: "horizontalRule", divider: "horizontalRule", hr: "horizontalRule",
  horizontal_rule: "horizontalRule", bullet_list: "bulletList", ordered_list: "orderedList",
  list_item: "listItem", code_block: "codeBlock", hard_break: "hardBreak", break: "hardBreak",
  img: "image", picture: "image",
};
const MARK_ALIASES: Record<string, string> = {
  strong: "bold", b: "bold", em: "italic", i: "italic",
  strikethrough: "strike", s: "strike", u: "underline", a: "link", hyperlink: "link",
};
/**
 * Attrs the admin editor itself emits, per node type (StarterKit heading 2/3,
 * codeBlock `language`, orderedList `start`/`type`; the AssetImage extension's
 * `width` + `data-document-id` on top of Image's own). Attrs are stored and
 * DELIVERED verbatim to every frontend, so anything outside this list — style,
 * class, event handlers, srcset — is dropped rather than passed through.
 */
const NODE_ATTRS: Record<string, ReadonlySet<string>> = {
  heading: new Set(["level"]),
  codeBlock: new Set(["language"]),
  orderedList: new Set(["start", "type"]),
  image: new Set(["src", "alt", "title", "width", "height", "data-document-id"]),
};
const LINK_ATTRS: ReadonlySet<string> = new Set(["href", "target", "rel", "title"]);
const LINK_TARGETS = new Set(["_blank", "_self"]);
/** The editor's configured heading levels (StarterKit `heading: { levels: [2, 3] }`). */
const HEADING_LEVEL = { min: 2, max: 3 };
const INLINE_NODES = new Set(["text", "hardBreak"]);
const VOID_NODES = new Set(["horizontalRule", "hardBreak", "image"]);
/** Parents whose content model is inline-only / block-only / listItem-only. */
const INLINE_PARENTS = new Set(["paragraph", "heading"]);
const BLOCK_PARENTS = new Set(["doc", "blockquote", "listItem"]);
const LIST_PARENTS = new Set(["bulletList", "orderedList"]);

export type RichTextNode = Record<string, unknown>;

const typeOf = (node: RichTextNode): string => (typeof node.type === "string" ? node.type : "");
const isInline = (node: RichTextNode): boolean => INLINE_NODES.has(typeOf(node));
const childNodes = (node: RichTextNode): RichTextNode[] => (Array.isArray(node.content) ? node.content.filter(isRecord) : []);

export const clampHeadingLevel = (level: unknown): number =>
  typeof level === "number" && Number.isFinite(level) ? Math.min(Math.max(Math.round(level), HEADING_LEVEL.min), HEADING_LEVEL.max) : HEADING_LEVEL.min;

const isScalar = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v);

/** The allowlisted, scalar-valued subset of `attrs`; undefined when nothing survives. */
function keepAttrs(attrs: unknown, allowed: ReadonlySet<string> | undefined): RichTextNode | undefined {
  if (!allowed || !isRecord(attrs)) return undefined;
  const out: RichTextNode = {};
  for (const [k, v] of Object.entries(attrs)) if (allowed.has(k) && isScalar(v)) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

/** Reduce a node's attrs to what the editor emits for its type (see NODE_ATTRS). */
function sanitizeAttrsInPlace(node: RichTextNode): void {
  const attrs = keepAttrs(node.attrs, NODE_ATTRS[typeOf(node)]);
  if (node.type === "heading") node.attrs = { ...attrs, level: clampHeadingLevel(attrs?.level) };
  else if (attrs) node.attrs = attrs;
  else delete node.attrs;
}

const isLinkTarget = (target: unknown): boolean => target === null || (typeof target === "string" && LINK_TARGETS.has(target));

function linkAttrs(attrs: unknown): RichTextNode | undefined {
  const kept = keepAttrs(attrs, LINK_ATTRS);
  if (kept && "target" in kept && !isLinkTarget(kept.target)) delete kept.target;
  return kept;
}

/**
 * Sanitize a node's marks IN PLACE: drop non-objects, alias types, keep only allowed
 * mark types, drop a `link` whose href isn't safe, and keep only a link's own attrs.
 *
 * An empty result KEEPS the empty array — that is the pinned contract ("unknown marks
 * dropped, array kept"), and both call sites must agree on it or hoisting an image
 * breaks the sanitizer's fixpoint.
 *
 * There is exactly ONE of these on purpose. The per-node walk and the image-hoist path
 * each had their own copy, and when the href check was added to only one, an image
 * lifted out of an invalid container kept an unfiltered `javascript:` link mark — the
 * hole the check exists to close. The fixpoint property test (sanitize∘sanitize ===
 * sanitize) is what surfaced the divergence.
 */
function sanitizeMarksInPlace(node: RichTextNode): void {
  if (!Array.isArray(node.marks)) return;
  node.marks = node.marks
    .filter(isRecord)
    .map((m) => ({ type: MARK_ALIASES[typeOf(m)] ?? typeOf(m), attrs: m.attrs }))
    .filter((m) => RICHTEXT_MARKS.has(m.type))
    .flatMap((m): RichTextNode[] => {
      if (m.type !== "link") return [{ type: m.type }];
      const attrs = linkAttrs(m.attrs);
      const href = attrs?.href;
      return typeof href === "string" && isSafeUrl(href) ? [{ type: "link", attrs }] : [];
    });
}

/** Collect the inline (text/hardBreak) descendants of arbitrarily-nested nodes. */
function inlineDescendants(nodes: RichTextNode[]): RichTextNode[] {
  return nodes.flatMap((n) => (isInline(n) ? [n] : inlineDescendants(childNodes(n))));
}

/** True when an image node carries a usable src (PM requires the attribute). */
function validImage(n: RichTextNode): boolean {
  const src = isRecord(n.attrs) ? n.attrs.src : undefined;
  // Scheme-checked, not merely non-empty: an image node used to accept any string,
  // so `src: "javascript:…"` / `data:text/html;…` survived the write chokepoint and
  // was delivered verbatim by the PUBLIC Delivery API.
  return typeof src === "string" && src !== "" && isSafeUrl(src);
}

/** Collect valid image descendants of RAW (pre-sanitize) nodes, aliased. */
function collectImages(children: unknown): RichTextNode[] {
  if (!Array.isArray(children)) return [];
  const out: RichTextNode[] = [];
  for (const n of children.filter(isRecord)) {
    if ((NODE_ALIASES[typeOf(n)] ?? n.type) !== "image") {
      out.push(...collectImages(n.content));
      continue;
    }
    if (!validImage(n)) continue;
    const img: RichTextNode = { ...n, type: "image" };
    delete img.content;
    // Same helpers as the per-node pass — a hoisted image must be byte-identical
    // to what re-sanitizing would produce (fixpoint), marks and attrs included.
    sanitizeMarksInPlace(img);
    sanitizeAttrsInPlace(img);
    out.push(img);
  }
  return out;
}

/** The keys a TipTap/ProseMirror node carries; everything else is dropped. */
const RT_NODE_KEYS = new Set(["type", "text", "attrs", "marks", "content"]);

function pickNodeKeys(raw: RichTextNode): RichTextNode {
  // Rebuild from the TipTap node shape only: any other key (`html`, `onclick`,
  // `raw`…) would otherwise ride through to the public delivery output.
  // (Input key order is kept, as the old spread did, so sanitizing twice is
  // byte-identical.)
  const node: RichTextNode = {};
  for (const [key, value] of Object.entries(raw)) {
    if (RT_NODE_KEYS.has(key)) node[key] = value;
  }
  return node;
}

function salvageUnknownNode(node: RichTextNode): RichTextNode[] {
  // Unknown type: hoist its (already-sanitized) children into this position.
  const inner = childNodes(node);
  if (typeof node.text === "string" && node.text !== "") {
    return [{ type: "text", text: node.text, ...(node.marks ? { marks: node.marks } : {}) }];
  }
  if (inner.length && inner.every(isInline)) return [{ type: "paragraph", content: inner }];
  return inner;
}

function sanitizeNode(raw: RichTextNode): RichTextNode[] {
  const node = pickNodeKeys(raw);
  const rawType = typeOf(node);
  const type = NODE_ALIASES[rawType] ?? rawType;
  node.type = type;
  sanitizeMarksInPlace(node);
  sanitizeAttrsInPlace(node);
  if (type === "text") {
    // PM forbids empty text nodes; a text node never has content.
    if (typeof node.text !== "string" || node.text === "") return [];
    delete node.content;
    return [node];
  }
  if (type === "image") {
    // PM requires the src attribute; a srcless image invalidates the doc.
    if (!validImage(node)) return [];
    delete node.content;
    return [node];
  }
  if (VOID_NODES.has(type)) delete node.content;
  else node.content = sanitizeRichTextNodes(node.content, type);
  if (!RICHTEXT_NODES.has(type)) return salvageUnknownNode(node);
  // Images can't live inside inline-only parents (paragraph/heading) and
  // would be silently dropped by the content-model pass — hoist them out
  // as block-level siblings instead.
  return INLINE_PARENTS.has(type) ? [node, ...collectImages(raw.content)] : [node];
}

function shapeListItems(nodes: RichTextNode[]): RichTextNode[] {
  // listItem children only: wrap loose blocks / inline runs. Empty containers
  // are dropped BEFORE wrapping (a listItem holding only an empty blockquote
  // is PM-invalid — found by the property suite's fixpoint check).
  const items: RichTextNode[] = [];
  for (const n of nodes) {
    if (isEmptyContainer(n)) continue;
    if (n.type === "listItem") items.push(n);
    else if (isInline(n)) items.push({ type: "listItem", content: [{ type: "paragraph", content: [n] }] });
    else items.push({ type: "listItem", content: [n] });
  }
  return items.filter((i) => childNodes(i).length > 0);
}

function shapeBlocks(nodes: RichTextNode[]): RichTextNode[] {
  // block content only: group consecutive loose inline nodes into paragraphs,
  // drop block containers that ended up empty (PM requires block+), and wrap
  // loose listItems in a list (a bare listItem under doc/blockquote is
  // PM-invalid — found by the property suite's fixpoint check). Consecutive
  // loose items merge into one bulletList.
  const out: RichTextNode[] = [];
  let run: RichTextNode[] = [];
  const flush = () => {
    if (run.length) out.push({ type: "paragraph", content: run });
    run = [];
  };
  for (const n of nodes) {
    if (isInline(n)) {
      run.push(n);
      continue;
    }
    flush();
    if (isEmptyContainer(n)) continue;
    if (n.type !== "listItem") {
      out.push(n);
      continue;
    }
    const prev = out[out.length - 1];
    if (prev?.type === "bulletList" && Array.isArray(prev.content)) prev.content.push(n);
    else out.push({ type: "bulletList", content: [n] });
  }
  flush();
  return out;
}

function shapeToParent(nodes: RichTextNode[], parentType: string): RichTextNode[] {
  if (parentType === "codeBlock") {
    // code blocks allow text only, without marks
    return inlineDescendants(nodes)
      .filter((n) => n.type === "text")
      .map((n) => ({ type: "text", text: n.text }));
  }
  // inline content only: flatten any block child to its inline descendants
  if (INLINE_PARENTS.has(parentType)) return inlineDescendants(nodes);
  if (LIST_PARENTS.has(parentType)) return shapeListItems(nodes);
  if (BLOCK_PARENTS.has(parentType)) return shapeBlocks(nodes);
  return nodes;
}

/** Sanitize a node list against the parent's content model. Returns a clean list. */
function sanitizeRichTextNodes(children: unknown, parentType: string): RichTextNode[] {
  if (!Array.isArray(children)) return [];
  // Pass 1 — per node: alias types, drop unknown marks, strip empty text nodes,
  // recurse, and salvage the children of unknown node types (drop the husk;
  // ONE unknown husk would otherwise blank the entire document in the editor).
  const nodes = children.filter(isRecord).flatMap(sanitizeNode);
  // Pass 2 — shape to the parent's content model (a structure violation also
  // makes PM reject the whole doc, e.g. a paragraph inside a paragraph).
  return shapeToParent(nodes, parentType);
}

/** A block container PM rejects when empty (block+ content model). */
function isEmptyContainer(n: RichTextNode): boolean {
  return (n.type === "blockquote" || n.type === "listItem" || LIST_PARENTS.has(typeOf(n))) && childNodes(n).length === 0;
}

/** Normalize a TipTap doc to the shape the admin editor can actually load. */
export function sanitizeRichTextDoc(doc: unknown): RichTextNode {
  const content = sanitizeRichTextNodes(isRecord(doc) ? doc.content : undefined, "doc");
  // The fallback paragraph carries content: [] like every sanitized paragraph,
  // so sanitize(sanitize(x)) === sanitize(x) exactly (single-pass fixpoint).
  // Only type + content: any other doc-level key is dropped like a node's.
  return { type: "doc", content: content.length ? content : [{ type: "paragraph", content: [] }] };
}
