export type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";
export const hasUnsaved = (s: SaveState): boolean => s === "dirty" || s === "saving" || s === "error";
