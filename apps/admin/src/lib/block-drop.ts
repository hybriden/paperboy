import type { BlockInstance, FieldDef } from "@paperboy/shared";

// Why: These rules must match the server's placement check, or a dropped block appears and then vanishes when the save is refused.
export interface DropPayload {
  kind?: string;
  documentId?: string;
  blockType?: string;
  name?: string;
}

export type DropResult =
  | { ok: true; block: BlockInstance }
  | { ok: false; reason: "not-area" | "bad-payload" | "not-allowed" | "unsupported-kind" };

let keyCounter = 0;
export const newBlockKey = () => `b_${Date.now().toString(36)}_${keyCounter++}`;

export function newBlock(
  spec: { blockType: string; inline: Record<string, unknown> } | { blockType: string; ref: string },
  key = newBlockKey(),
): BlockInstance {
  return "ref" in spec
    ? { key, blockType: spec.blockType, display: "automatic", inline: null, ref: spec.ref }
    : { key, blockType: spec.blockType, display: "automatic", inline: spec.inline, ref: null };
}

export function blockInstanceFromDrop(payload: DropPayload, field: FieldDef, key: string, nestedOnly?: ReadonlySet<string>): DropResult {
  if (field.type !== "contentArea") return { ok: false, reason: "not-area" };
  if (!payload?.documentId || !payload?.blockType) return { ok: false, reason: "bad-payload" };

  if (payload.kind === "block") {
    const allowed = !field.allowedBlocks.length || field.allowedBlocks.includes(payload.blockType);
    if (!allowed) return { ok: false, reason: "not-allowed" };
    if (!field.allowedBlocks.length && nestedOnly?.has(payload.blockType)) return { ok: false, reason: "not-allowed" };
  } else if (payload.kind !== "page") {
    return { ok: false, reason: "unsupported-kind" };
  }

  return { ok: true, block: newBlock({ blockType: payload.blockType, ref: payload.documentId }, key) };
}

export function insertBlockAt(
  current: BlockInstance[],
  block: BlockInstance,
  index?: number | null,
): BlockInstance[] {
  const next = [...current];
  if (typeof index === "number" && Number.isInteger(index)) {
    const clamped = Math.max(0, Math.min(next.length, index));
    next.splice(clamped, 0, block);
  } else {
    next.push(block);
  }
  return next;
}
