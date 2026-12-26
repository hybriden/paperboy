import type { BlockInstance, ContentTypeDef } from "@paperboy/shared";
import { isRecord } from "./narrow.js";

// Why: The step holds the block's key, not its index, so it survives the block being dragged while the pane is open.
export interface BlockPathStep {
  field: string;
  key: string;
}

export type BlockPath = BlockPathStep[];

function isBlockList(value: unknown[]): value is BlockInstance[] {
  return value.every(isRecord);
}

export function blocksOf(value: unknown): BlockInstance[] {
  if (!Array.isArray(value)) return [];
  const items: unknown[] = value;
  if (!isBlockList(items)) throw new Error("A content area holds something that is not a block");
  return items;
}

function areaOf(data: Record<string, unknown>, field: string): BlockInstance[] {
  return blocksOf(data[field]);
}

export function blockAtPath(data: Record<string, unknown>, path: BlockPath): BlockInstance | null {
  let current = data;
  let block: BlockInstance | null = null;
  for (const step of path) {
    const found = areaOf(current, step.field).find((b) => b.key === step.key);
    if (!found) return null;
    block = found;
    current = found.inline ?? {};
  }
  return block;
}

export function resolveBlockPath(
  data: Record<string, unknown>,
  path: { field: string; blockIndex: number }[],
): BlockPath | null {
  const result: BlockPath = [];
  let current = data;
  for (const step of path) {
    const blocks = areaOf(current, step.field);
    const block = blocks[step.blockIndex];
    if (!block || !block.key) return null;
    result.push({ field: step.field, key: block.key });
    current = block.inline ?? {};
  }
  return result;
}

export function updateBlockAtPath(
  data: Record<string, unknown>,
  path: BlockPath,
  update: (block: BlockInstance) => BlockInstance,
): Record<string, unknown> {
  const head = path[0];
  if (!head) return data;
  const rest = path.slice(1);
  const arr = areaOf(data, head.field);
  let changed = false;
  const nextArr = arr.map((b) => {
    if (b.key !== head.key) return b;
    if (rest.length === 0) {
      changed = true;
      return update(b);
    }
    const inlineData = b.inline ?? {};
    const nextInline = updateBlockAtPath(inlineData, rest, update);
    if (nextInline === inlineData) return b;
    changed = true;
    return { ...b, inline: nextInline };
  });
  if (!changed) return data;
  return { ...data, [head.field]: nextArr };
}

const SUMMARY_FIELDS = ["heading", "title", "name", "label", "question", "topic", "quote", "text", "intro"];

export function blockSummary(block: BlockInstance, type?: ContentTypeDef): string {
  const data = block.inline ?? {};
  const asText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

  for (const name of SUMMARY_FIELDS) {
    const found = asText(data[name]);
    if (found) return found;
  }
  for (const f of type?.fields ?? []) {
    if (f.type !== "text" && f.type !== "select") continue;
    const found = asText(data[f.name]);
    if (found) return found;
  }
  return "";
}

