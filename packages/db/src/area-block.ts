import { scalarToString } from "@paperboy/shared";
import { isRecord } from "./narrow.js";

export const documentIdOf = (v: unknown): string | null => (isRecord(v) && typeof v.documentId === "string" && v.documentId ? v.documentId : null);

export interface AreaBlock {
  blockType: string;
  ref: string | null;
  inline: Record<string, unknown> | null;
}

export function areaBlockOf(entry: unknown): AreaBlock {
  if (!isRecord(entry)) return { blockType: "", ref: null, inline: null };
  return {
    blockType: scalarToString(entry.blockType),
    ref: typeof entry.ref === "string" && entry.ref ? entry.ref : null,
    inline: isRecord(entry.inline) ? entry.inline : null,
  };
}
