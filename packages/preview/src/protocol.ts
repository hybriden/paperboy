// Why: The admin and the frontends deploy independently, so the protocol may only grow, and unknown messages must be ignored.

export const PROTOCOL_VERSION = 1;

export const ATTR = {
  field: "data-pb-field",
  area: "data-pb-area",
  blockIndex: "data-pb-block-index",
  blockType: "data-pb-block-type",
} as const;

export const DRAG_MIME = "application/x-paperboy";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Caret {
  snippet: string;
  offset: number;
}

export interface ReadyMessage {
  type: "paperboy:preview-ready";
  version: number;
}

export interface PreviewBlockPathStep {
  field: string;
  blockIndex: number;
}

export interface EditMessage {
  type: "paperboy:edit";
  field: string | null;
  blockIndex: number | null;
  blockType?: string | null;
  rect: Rect;
  click?: { x: number; y: number };
  caret?: Caret | null;
  path?: PreviewBlockPathStep[];
}

export interface RectMessage {
  type: "paperboy:rect";
  field: string | null;
  blockIndex: number | null;
  rect: Rect | null;
}

export interface DropMessage {
  type: "paperboy:drop";
  field: string | null;
  payload: unknown;
  index?: number | null;
  path?: PreviewBlockPathStep[];
}

export interface AddBlockMessage {
  type: "paperboy:add-block";
  field: string | null;
  rect: Rect;
  index?: number | null;
  path?: PreviewBlockPathStep[];
}

export interface PatchMessage {
  type: "paperboy:patch";
  field: string;
  text?: string;
  html?: string;
  blockIndex?: number | null;
}

export interface FocusMessage {
  type: "paperboy:focus";
  field: string;
  blockIndex?: number | null;
  path?: PreviewBlockPathStep[];
}

export interface DragSourceMessage {
  type: "paperboy:dragsource";
  payload: unknown;
}

export interface DragEndMessage {
  type: "paperboy:dragend";
}

export interface PingMessage {
  type: "paperboy:ping";
}

export interface DragAtMessage {
  type: "paperboy:drag-at";
  x: number;
  y: number;
}

export interface DropAtMessage {
  type: "paperboy:drop-at";
  x: number;
  y: number;
  payload: unknown;
}

export type FromPreview = ReadyMessage | EditMessage | RectMessage | DropMessage | AddBlockMessage;
export type ToPreview =
  | PatchMessage
  | FocusMessage
  | DragSourceMessage
  | DragEndMessage
  | DragAtMessage
  | DropAtMessage
  | PingMessage
  | RectMessage;
export type PaperboyMessage = FromPreview | ToPreview;

const KNOWN_TYPES = new Set<string>([
  "paperboy:preview-ready",
  "paperboy:edit",
  "paperboy:rect",
  "paperboy:drop",
  "paperboy:add-block",
  "paperboy:patch",
  "paperboy:focus",
  "paperboy:dragsource",
  "paperboy:dragend",
  "paperboy:drag-at",
  "paperboy:drop-at",
  "paperboy:ping",
]);

const PATCH_OR_FOCUS = new Set(["paperboy:patch", "paperboy:focus"]);

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isIndex = (value: unknown): boolean => isInteger(value) && value >= 0;
const isSafeKey = (value: unknown): boolean => typeof value === "string" && !DANGEROUS_KEYS.has(value);
const isPathStep = (step: unknown): boolean => isObject(step) && isSafeKey(step.field) && isIndex(step.blockIndex);

function isPreviewMessage(data: unknown): data is PaperboyMessage {
  if (!isObject(data)) return false;
  const { type, blockIndex, index, path, field } = data;
  if (typeof type !== "string" || !KNOWN_TYPES.has(type)) return false;
  // Why: The bridge puts blockIndex into a selector unescaped, so anything but an integer could throw in the listener.
  if (blockIndex != null && !isInteger(blockIndex)) return false;
  if (index != null && !isIndex(index)) return false;
  if (path != null && !(Array.isArray(path) && Array.from(path).every(isPathStep))) return false;
  if (field == null) return !PATCH_OR_FOCUS.has(type);
  return isSafeKey(field);
}

export function parsePreviewMessage(data: unknown): PaperboyMessage | null {
  return isPreviewMessage(data) ? data : null;
}

export const patchMessage = (
  field: string,
  content: { text?: string; html?: string },
  opts?: { blockIndex?: number | null },
): PatchMessage => ({
  type: "paperboy:patch",
  field,
  ...content,
  ...(opts?.blockIndex != null ? { blockIndex: opts.blockIndex } : {}),
});

export const focusMessage = (field: string, opts?: { blockIndex?: number | null; path?: PreviewBlockPathStep[] }): FocusMessage => ({
  type: "paperboy:focus",
  field,
  ...(opts?.blockIndex != null ? { blockIndex: opts.blockIndex } : {}),
  ...(opts?.path?.length ? { path: opts.path } : {}),
});

export const dragSourceMessage = (payload: unknown): DragSourceMessage => ({ type: "paperboy:dragsource", payload });

export const dragEndMessage = (): DragEndMessage => ({ type: "paperboy:dragend" });

export const pingMessage = (): PingMessage => ({ type: "paperboy:ping" });

export const dragAtMessage = (x: number, y: number): DragAtMessage => ({ type: "paperboy:drag-at", x, y });

export const dropAtMessage = (x: number, y: number, payload: unknown): DropAtMessage => ({ type: "paperboy:drop-at", x, y, payload });

export const rectMessage = (
  field: string | null,
  rect: Rect | null,
  opts?: { blockIndex?: number | null },
): RectMessage => ({
  type: "paperboy:rect",
  field,
  blockIndex: opts?.blockIndex ?? null,
  rect,
});
