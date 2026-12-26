import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { overlayAnchor } from "../../lib/overlay-anchor.js";
import { Surface } from "../ui/surface.js";
import type { PreviewOverlay } from "./types.js";

const CARD_W = 380;

export function OverlayCard({ overlay, scale, tx, box }: { overlay: PreviewOverlay; scale: number; tx: number; box: { w: number; h: number } }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const overlayN = overlay.n;
  useEffect(() => {
    const card = cardRef.current;
    const control =
      card?.querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"]') ??
      card?.querySelector<HTMLElement>('button:not([aria-label="Close"])');
    (control ?? card)?.focus();
  }, [overlayN]);

  const [cardH, setCardH] = useState(0);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const measure = () => setCardH(card.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(card);
    return () => ro.disconnect();
  }, [overlayN]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") overlay.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  const anchor = overlayAnchor({ rect: overlay.rect, ox: overlay.ox, oy: overlay.oy, scale, tx, pane: box, cardW: CARD_W, cardH });
  return (
    <>
      <div
        className="pointer-events-none absolute z-10 rounded-xs ring-2 ring-accent"
        style={anchor.ring}
        aria-hidden
      />
      <Surface
        ref={cardRef}
        tabIndex={-1}
        elevation={2}
        radius="lg"
        className="absolute z-20 flex flex-col overflow-hidden"
        style={{ ...anchor.card, width: CARD_W }}
        role="dialog"
        aria-label={overlay.label ?? "Edit property"}
      >
        {overlay.content}
      </Surface>
    </>
  );
}
