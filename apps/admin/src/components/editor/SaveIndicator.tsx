import type { SaveState } from "./save-state.js";

export function SaveIndicator({ state }: { state: SaveState }) {
  const map: Record<SaveState, { text: string; cls: string }> = {
    idle: { text: "", cls: "" },
    dirty: { text: "Unsaved changes", cls: "text-draft" },
    saving: { text: "Saving…", cls: "text-muted" },
    saved: { text: "All changes saved", cls: "text-published" },
    error: { text: "Save failed", cls: "text-danger" },
  };
  const s = map[state];
  if (!s.text) return null;
  return <span className={`text-xs ${s.cls}`} aria-live="polite" data-testid="save-indicator">{s.text}</span>;
}
