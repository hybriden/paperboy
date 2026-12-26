export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
/** Edits the server doesn't have yet. A FAILED save counts: its edits are still only on screen. */
export const hasUnsaved = (s: SaveState): boolean => s === "dirty" || s === "saving" || s === "error";
