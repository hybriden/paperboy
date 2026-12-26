import { isRecord, isString, parseJson } from "./narrow.js";

export interface DragPayload {
  kind?: string;
  documentId?: string;
  blockType?: string;
  url?: string;
  alt?: string;
}

export function parseDragPayload(raw: string): DragPayload | null {
  let parsed: unknown;
  try {
    parsed = parseJson(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const text = (key: keyof DragPayload): string | undefined => {
    const value = parsed[key];
    return isString(value) ? value : undefined;
  };
  return { kind: text("kind"), documentId: text("documentId"), blockType: text("blockType"), url: text("url"), alt: text("alt") };
}
