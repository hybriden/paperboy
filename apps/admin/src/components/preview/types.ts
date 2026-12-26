/** Element rect inside the iframe's viewport (CSS px, pre-scale). */
export interface PbRect { x: number; y: number; w: number; h: number }
export type PreviewMode = "inspect" | "edit";

/** Anchored on-page editor: rect + click offset from the bridge, content from
 *  Editor. The card opens at the CLICK point (ox/oy within the element) — a
 *  very tall element would otherwise push it out of sight. `n` is bumped per
 *  open: focus moves into the card once per open, not on every reflow. */
export interface PreviewOverlay {
  rect: PbRect;
  ox: number;
  oy: number;
  content: React.ReactNode;
  onClose: () => void;
  label?: string;
  n: number;
}

/** Live DOM patch for the page (text/html swap, no reload) — keyed by n. */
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
