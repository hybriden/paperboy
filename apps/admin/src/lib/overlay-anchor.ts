const GAP = 8;
const BELOW_CLICK = 14;
const LEFT_OF_CLICK = 40;

export interface OverlayAnchorInput {
  rect: { x: number; y: number; w: number; h: number };
  ox: number;
  oy: number;
  scale: number;
  tx: number;
  pane: { w: number; h: number };
  cardW: number;
  cardH: number;
}

export interface OverlayAnchor {
  ring: { left: number; top: number; width: number; height: number };
  card: { left: number; top: number; maxHeight: number };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

// Why: The card's height varies with its content, and a fixed allowance once put the end of the block palette below the pane.
export function overlayAnchor(i: OverlayAnchorInput): OverlayAnchor {
  const ring = {
    left: i.tx + i.rect.x * i.scale,
    top: i.rect.y * i.scale,
    width: i.rect.w * i.scale,
    height: i.rect.h * i.scale,
  };
  const clickX = i.tx + (i.rect.x + i.ox) * i.scale;
  const clickY = (i.rect.y + i.oy) * i.scale;
  const maxHeight = Math.max(0, i.pane.h - GAP * 2);
  const height = i.cardH > 0 ? Math.min(i.cardH, maxHeight) : maxHeight;
  return {
    ring,
    card: {
      left: clamp(clickX - LEFT_OF_CLICK, GAP, i.pane.w - i.cardW - GAP),
      top: clamp(clickY + BELOW_CLICK, GAP, i.pane.h - height - GAP),
      maxHeight,
    },
  };
}
