import { type RichTextNode, clampHeadingLevel } from "./richtext.js";
import { isRecord, scalarToString } from "./values.js";

// TipTap doc → Markdown / plain text. Agents reliably send rich docs for
// markdown/text fields; the conversion must PRESERVE STRUCTURE. (The previous
// flattener concatenated text nodes with no separators — "HeadingBody text…" —
// destroying the content while reporting success, which sent a real agent into
// a stuck retry loop.)
function childList(node: RichTextNode): unknown[] {
  return Array.isArray(node.content) ? node.content : [];
}

function attr(node: RichTextNode, name: string): unknown {
  return isRecord(node.attrs) ? node.attrs[name] : undefined;
}

function imageText(node: RichTextNode, md: boolean): string {
  const alt = scalarToString(attr(node, "alt"));
  return md ? `![${alt}](${scalarToString(attr(node, "src"))})` : alt;
}

const MARK_DELIMITERS: ReadonlyMap<unknown, string> = new Map([
  ["bold", "**"],
  ["strong", "**"],
  ["italic", "*"],
  ["em", "*"],
  ["code", "`"],
  ["strike", "~~"],
]);

function withMarkdownMarks(text: string, marks: unknown): string {
  let marked = text;
  for (const mark of Array.isArray(marks) ? marks.filter(isRecord) : []) {
    const delimiter = MARK_DELIMITERS.get(mark.type);
    if (delimiter) marked = `${delimiter}${marked}${delimiter}`;
    else if (mark.type === "link") marked = `[${marked}](${scalarToString(attr(mark, "href")) || "#"})`;
  }
  return marked;
}

function ttInline(nodes: unknown[], md: boolean): string {
  return nodes
    .filter(isRecord)
    .map((n) => {
      if (n.type === "hardBreak") return md ? "  \n" : "\n";
      if (n.type === "image") return imageText(n, md);
      const text = typeof n.text === "string" ? n.text : ttInline(childList(n), md);
      return md ? withMarkdownMarks(text, n.marks) : text;
    })
    .join("");
}

function headingText(node: RichTextNode, md: boolean): string {
  const text = ttInline(childList(node), md);
  if (!md) return text;
  const level = Number(attr(node, "level"));
  const lvl = Math.min(Math.max(Number.isFinite(level) ? level : 2, 1), 6);
  return `${"#".repeat(lvl)} ${text}`;
}

function listText(node: RichTextNode, md: boolean): string {
  const bullet = md ? "-" : "•";
  return childList(node)
    .map((li, i) => {
      const inner = ttBlocks(isRecord(li) ? childList(li) : [], md).join(md ? "\n  " : "\n");
      return node.type === "orderedList" ? `${i + 1}. ${inner}` : `${bullet} ${inner}`;
    })
    .join("\n");
}

function ttBlocks(nodes: unknown[], md: boolean): string[] {
  const out: string[] = [];
  for (const n of nodes.filter(isRecord)) {
    switch (n.type) {
      case "heading":
        out.push(headingText(n, md));
        break;
      case "paragraph":
        out.push(ttInline(childList(n), md));
        break;
      case "bulletList":
      case "orderedList":
        out.push(listText(n, md));
        break;
      case "blockquote":
        out.push(ttBlocks(childList(n), md).join("\n\n").split("\n").map((l) => (md ? `> ${l}` : l)).join("\n"));
        break;
      case "codeBlock": {
        const code = ttInline(childList(n), false);
        out.push(md ? `\`\`\`\n${code}\n\`\`\`` : code);
        break;
      }
      case "horizontalRule":
        if (md) out.push("---");
        break;
      case "image":
        out.push(imageText(n, md));
        break;
      default:
        // Unknown wrapper: descend; bare inline content becomes its own block.
        if (Array.isArray(n.content)) out.push(...ttBlocks(n.content, md));
        else if (typeof n.text === "string" && n.text) out.push(n.text);
    }
  }
  return out.filter((b) => b.trim() !== "");
}

const topLevelNodes = (doc: unknown): unknown[] => (isRecord(doc) && Array.isArray(doc.content) ? doc.content : [doc]);

/** TipTap doc → Markdown (structure preserved: headings, lists, marks, links). */
export function tiptapToMarkdown(doc: unknown): string {
  return ttBlocks(topLevelNodes(doc), true).join("\n\n").trim();
}

/** TipTap doc → plain text, blocks separated (single-line `text` fields). */
export function tiptapToPlainText(doc: unknown): string {
  return ttBlocks(topLevelNodes(doc), false).join("\n").trim();
}

/**
 * Parse inline Markdown (code, links, bold, italic) into TipTap text nodes
 * with marks. Pragmatic, single-level: unmatched/over-nested markers fall
 * through as literal text. Precedence: code span → link → bold → italic.
 */
function mdInline(text: string): RichTextNode[] {
  const nodes: RichTextNode[] = [];
  const pushText = (t: string, marks?: RichTextNode[]) => {
    if (!t) return;
    nodes.push(marks && marks.length ? { type: "text", text: t, marks } : { type: "text", text: t });
  };
  const re = MD_PATTERNS.inline;
  let rest = text;
  while (rest.length) {
    const m = re.exec(rest);
    if (!m) {
      pushText(rest);
      break;
    }
    if (m.index > 0) pushText(rest.slice(0, m.index));
    const tok = m[0];
    if (m[1]) {
      pushText(tok.slice(1, -1), [{ type: "code" }]);
    } else if (m[2]) {
      const [, label = tok, href] = MD_PATTERNS.link.exec(tok) ?? [];
      pushText(label, href === undefined ? [] : [{ type: "link", attrs: { href } }]);
    } else if (m[3]) {
      pushText(tok.replace(MD_PATTERNS.boldOpen, "").replace(MD_PATTERNS.boldClose, ""), [{ type: "bold" }]);
    } else if (m[4]) {
      pushText(tok.replace(MD_PATTERNS.italicOpen, "").replace(MD_PATTERNS.italicClose, ""), [{ type: "italic" }]);
    }
    rest = rest.slice(m.index + tok.length);
  }
  return nodes;
}

/**
 * Every regex the Markdown parser runs on agent-supplied text, in one place so a
 * test can hold each of them to safe-regex (no nested quantifiers). They run per
 * line on every Markdown string written to a richtext field, by any Author or
 * MCP token, so one backtracking pattern here is a one-request event-loop
 * freeze: `/^(\s*[-*_]\s*){3,}$/` doubled its runtime per "- " and took 1.3 s
 * at 27 markers.
 */
export const MD_PATTERNS = {
  newline: /\r\n?/g,
  blockStart: /^(#{1,6}\s|```|>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/,
  whitespace: /\s+/g,
  /** Tested against the line with ALL whitespace removed: one marker kind, ≥3 of it (CommonMark). */
  thematicBreak: /^(?:-{3,}|\*{3,}|_{3,})$/,
  heading: /^(#{1,6})\s+(.*)$/,
  quote: /^>\s?/,
  bullet: /^\s*[-*+]\s+/,
  ordered: /^\s*\d+\.\s+/,
  // Inline precedence: code span → link → bold → italic. Underscore emphasis
  // needs a non-word boundary on both sides (CommonMark's intraword rule), or
  // `snake_case_name` is parsed as snake + *case* + name.
  inline: /(`[^`]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w))|(\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w))/,
  link: /\[([^\]]+)\]\(([^)\s]+)\)/,
  boldOpen: /^(\*\*|__)/,
  boldClose: /(\*\*|__)$/,
  italicOpen: /^[*_]/,
  italicClose: /[*_]$/,
} as const;

const isThematicBreak = (line: string): boolean => MD_PATTERNS.thematicBreak.test(line.replace(MD_PATTERNS.whitespace, ""));
const isFence = (line: string): boolean => line.trim().startsWith("```");

interface LineCursor {
  lines: string[];
  next: number;
}

function takeWhile(cursor: LineCursor, belongs: (line: string) => boolean): string[] {
  const taken: string[] = [];
  for (let line = cursor.lines[cursor.next]; line !== undefined && belongs(line); line = cursor.lines[cursor.next]) {
    taken.push(line);
    cursor.next++;
  }
  return taken;
}

function takeList(cursor: LineCursor, type: string, marker: RegExp): RichTextNode {
  const items = takeWhile(cursor, (l) => marker.test(l));
  return {
    type,
    content: items.map((item) => ({ type: "listItem", content: [{ type: "paragraph", content: mdInline(item.replace(marker, "")) }] })),
  };
}

function takeBlock(cursor: LineCursor, line: string): RichTextNode {
  if (isFence(line)) {
    cursor.next++;
    const code = takeWhile(cursor, (l) => !isFence(l));
    cursor.next++; // closing fence
    return { type: "codeBlock", content: code.length ? [{ type: "text", text: code.join("\n") }] : [] };
  }
  if (isThematicBreak(line)) {
    cursor.next++;
    return { type: "horizontalRule" };
  }
  const heading = MD_PATTERNS.heading.exec(line);
  if (heading) {
    cursor.next++;
    const [, hashes = "", title = ""] = heading;
    return { type: "heading", attrs: { level: clampHeadingLevel(hashes.length) }, content: mdInline(title.trim()) };
  }
  if (MD_PATTERNS.quote.test(line)) {
    const quoted = takeWhile(cursor, (l) => MD_PATTERNS.quote.test(l)).map((l) => l.replace(MD_PATTERNS.quote, ""));
    return { type: "blockquote", content: [{ type: "paragraph", content: mdInline(quoted.join("\n")) }] };
  }
  if (MD_PATTERNS.bullet.test(line)) return takeList(cursor, "bulletList", MD_PATTERNS.bullet);
  if (MD_PATTERNS.ordered.test(line)) return takeList(cursor, "orderedList", MD_PATTERNS.ordered);
  // Paragraph: gather consecutive lines until a blank line or a block start.
  cursor.next++;
  const more = takeWhile(cursor, (l) => l.trim() !== "" && !MD_PATTERNS.blockStart.test(l) && !isThematicBreak(l));
  return { type: "paragraph", content: mdInline([line, ...more].join("\n")) };
}

/**
 * Markdown → TipTap doc, constrained to the richtext editor schema (StarterKit
 * heading 2/3 + lists/quote/code + Link). Agents send Markdown to richtext
 * fields (set_field is a plain string); wrapping it as literal plaintext
 * rendered "#", "**", "-" verbatim (2026-06-07). Pragmatic — common Markdown,
 * not full CommonMark — and the sanitizer normalises whatever this produces.
 */
export function markdownToTiptapDoc(src: string): RichTextNode {
  const cursor: LineCursor = { lines: String(src).replace(MD_PATTERNS.newline, "\n").split("\n"), next: 0 };
  const out: RichTextNode[] = [];
  for (let line = cursor.lines[cursor.next]; line !== undefined; line = cursor.lines[cursor.next]) {
    if (line.trim() === "") cursor.next++;
    else out.push(takeBlock(cursor, line));
  }
  return { type: "doc", content: out.length ? out : [{ type: "paragraph", content: [] }] };
}

export function looksLikeTiptapDoc(v: unknown): boolean {
  return isRecord(v) && (v.type === "doc" || Array.isArray(v.content));
}
