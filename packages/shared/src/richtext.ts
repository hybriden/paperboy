import { isSafeUrl } from "./url.js";
import { isRecord } from "./values.js";

// Why: One node outside the editor's schema makes it open empty, and the next save would then wipe the field.
const RICHTEXT_NODES = new Set([
  "doc", "paragraph", "text", "heading", "blockquote", "bulletList",
  "orderedList", "listItem", "codeBlock", "horizontalRule", "hardBreak",
  "image",
]);
const RICHTEXT_MARKS = new Set(["bold", "italic", "strike", "code", "underline", "link"]);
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
// Why: Attributes are delivered as stored to every frontend, so style, class and event handlers must be dropped here.
const NODE_ATTRS: Record<string, ReadonlySet<string>> = {
  heading: new Set(["level"]),
  codeBlock: new Set(["language"]),
  orderedList: new Set(["start", "type"]),
  image: new Set(["src", "alt", "title", "width", "height", "data-document-id"]),
};
const LINK_ATTRS: ReadonlySet<string> = new Set(["href", "target", "rel", "title"]);
const LINK_TARGETS = new Set(["_blank", "_self"]);
const HEADING_LEVEL = { min: 2, max: 3 };
const INLINE_NODES = new Set(["text", "hardBreak"]);
const VOID_NODES = new Set(["horizontalRule", "hardBreak", "image"]);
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

function keepAttrs(attrs: unknown, allowed: ReadonlySet<string> | undefined): RichTextNode | undefined {
  if (!allowed || !isRecord(attrs)) return undefined;
  const out: RichTextNode = {};
  for (const [k, v] of Object.entries(attrs)) if (allowed.has(k) && isScalar(v)) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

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

// Why: Keep one copy of this: a second one missed the link check and let a javascript: link through on moved images.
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

function inlineDescendants(nodes: RichTextNode[]): RichTextNode[] {
  return nodes.flatMap((n) => (isInline(n) ? [n] : inlineDescendants(childNodes(n))));
}

function validImage(n: RichTextNode): boolean {
  const src = isRecord(n.attrs) ? n.attrs.src : undefined;
  return typeof src === "string" && src !== "" && isSafeUrl(src);
}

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
    sanitizeMarksInPlace(img);
    sanitizeAttrsInPlace(img);
    out.push(img);
  }
  return out;
}

const RT_NODE_KEYS = new Set(["type", "text", "attrs", "marks", "content"]);

function pickNodeKeys(raw: RichTextNode): RichTextNode {
  // Why: Spreading the node would carry extra keys such as html or onclick into the public output.
  const node: RichTextNode = {};
  for (const [key, value] of Object.entries(raw)) {
    if (RT_NODE_KEYS.has(key)) node[key] = value;
  }
  return node;
}

function salvageUnknownNode(node: RichTextNode): RichTextNode[] {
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
    if (typeof node.text !== "string" || node.text === "") return [];
    delete node.content;
    return [node];
  }
  if (type === "image") {
    if (!validImage(node)) return [];
    delete node.content;
    return [node];
  }
  if (VOID_NODES.has(type)) delete node.content;
  else node.content = sanitizeRichTextNodes(node.content, type);
  if (!RICHTEXT_NODES.has(type)) return salvageUnknownNode(node);
  return INLINE_PARENTS.has(type) ? [node, ...collectImages(raw.content)] : [node];
}

function shapeListItems(nodes: RichTextNode[]): RichTextNode[] {
  // Why: Empty containers must go before wrapping, because a list item that holds only an empty blockquote is invalid in the editor.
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
    return inlineDescendants(nodes)
      .filter((n) => n.type === "text")
      .map((n) => ({ type: "text", text: n.text }));
  }
  if (INLINE_PARENTS.has(parentType)) return inlineDescendants(nodes);
  if (LIST_PARENTS.has(parentType)) return shapeListItems(nodes);
  if (BLOCK_PARENTS.has(parentType)) return shapeBlocks(nodes);
  return nodes;
}

function sanitizeRichTextNodes(children: unknown, parentType: string): RichTextNode[] {
  if (!Array.isArray(children)) return [];
  const nodes = children.filter(isRecord).flatMap(sanitizeNode);
  return shapeToParent(nodes, parentType);
}

function isEmptyContainer(n: RichTextNode): boolean {
  return (n.type === "blockquote" || n.type === "listItem" || LIST_PARENTS.has(typeOf(n))) && childNodes(n).length === 0;
}

export function sanitizeRichTextDoc(doc: unknown): RichTextNode {
  const content = sanitizeRichTextNodes(isRecord(doc) ? doc.content : undefined, "doc");
  return { type: "doc", content: content.length ? content : [{ type: "paragraph", content: [] }] };
}
