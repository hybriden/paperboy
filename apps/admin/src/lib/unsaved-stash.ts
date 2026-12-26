// Why: The user is part of the key so another account signing in on this tab is never offered someone else's edits.
import { isRecord, parseJson } from "./narrow.js";

export interface UnsavedEdits {
  name: string;
  slug: string | null;
  displayInNav: boolean;
  data: Record<string, unknown>;
}

function isUnsavedEdits(value: unknown): value is UnsavedEdits {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    (value.slug === null || typeof value.slug === "string") &&
    typeof value.displayInNav === "boolean" &&
    isRecord(value.data)
  );
}

const key = (userId: string, documentId: string, locale: string) => `paperboy.unsaved:${userId}:${documentId}:${locale}`;

export function stashUnsaved(userId: string, documentId: string, locale: string, edits: UnsavedEdits): void {
  try {
    sessionStorage.setItem(key(userId, documentId, locale), JSON.stringify(edits));
  } catch {
    // Why: Storage can be blocked, and then there is just nothing to offer back later.
  }
}

export function readUnsaved(userId: string, documentId: string, locale: string): UnsavedEdits | null {
  try {
    const raw = sessionStorage.getItem(key(userId, documentId, locale));
    const edits = raw ? parseJson(raw) : null;
    return isUnsavedEdits(edits) ? edits : null;
  } catch {
    return null;
  }
}

export function clearUnsaved(userId: string, documentId: string, locale: string): void {
  try {
    sessionStorage.removeItem(key(userId, documentId, locale));
  } catch {
    // Why: If storage is blocked, nothing was stashed and there is nothing to clear.
  }
}
