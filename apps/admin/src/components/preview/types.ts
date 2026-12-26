export interface PbRect { x: number; y: number; w: number; h: number }
export type PreviewMode = "inspect" | "edit";

export interface PreviewOverlay {
  rect: PbRect;
  ox: number;
  oy: number;
  content: React.ReactNode;
  onClose: () => void;
  label?: string;
  n: number;
}

export interface LivePatch {
  field: string;
  text?: string;
  html?: string;
  blockIndex?: number;
  n: number;
}

export interface FocusedField {
  field: string;
  blockIndex?: number;
  n: number;
}
