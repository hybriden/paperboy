// Why: The target editor may mount after the message arrives, so the caret waits in a mailbox instead of being passed as a prop.

import { isRecord } from "./narrow.js";

export interface PbCaret {
  snippet: string;
  offset: number;
}

const pending = new Map<string, PbCaret>();

export function postCaret(id: string, caret: PbCaret): void {
  pending.set(id, caret);
  window.dispatchEvent(new CustomEvent("pb:caret", { detail: { id } }));
  setTimeout(() => pending.delete(id), 4000);
}

export function isCaretEventFor(event: Event, id: string): boolean {
  if (!(event instanceof CustomEvent)) return false;
  const detail: unknown = event.detail;
  return isRecord(detail) && detail.id === id;
}

export function takeCaret(id: string): PbCaret | null {
  const c = pending.get(id) ?? null;
  pending.delete(id);
  return c;
}
