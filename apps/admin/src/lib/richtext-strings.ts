import { isRecord } from "./narrow.js";

type TextNode = Record<string, unknown> & { text: string };

function isTextNode(node: Record<string, unknown>): node is TextNode {
  return node.type === "text" && typeof node.text === "string";
}

function visit(node: unknown, fn: (n: TextNode) => void): void {
  if (!isRecord(node)) return;
  if (isTextNode(node)) fn(node);
  if (Array.isArray(node.content)) for (const c of node.content) visit(c, fn);
}

export function collectRichTextStrings(doc: unknown): string[] {
  const out: string[] = [];
  visit(doc, (n) => out.push(n.text));
  return out;
}

// Why: A short or failed translation batch must never blank text, so a missing replacement keeps the original.
export function applyRichTextStrings(doc: unknown, strings: readonly (string | undefined)[]): unknown {
  const clone = structuredClone(doc);
  let i = 0;
  visit(clone, (n) => {
    const next = strings[i];
    if (typeof next === "string") n.text = next;
    i++;
  });
  return clone;
}
