import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { overlayAnchor } from "../../lib/overlay-anchor.js";
import { Surface } from "../ui/surface.js";
import type { PreviewOverlay } from "./types.js";

const CARD_W = 380;

export function OverlayCard({ overlay, scale, tx, box }: { overlay: PreviewOverlay; scale: number; tx: number; box: { w: number; h: number } }) {
  // The card is a dialog, so it takes focus when it opens: the field itself when
  // one is mounted, else the first control that isn't Close, else the card.
  const cardRef = useRef<HTMLDivElement>(null);
  const overlayN = overlay.n;
  useEffect(() => {
    const card = cardRef.current;
    const control =
      card?.querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"]') ??
      card?.querySelector<HTMLElement>('button:not([aria-label="Close"])');
    (control ?? card)?.focus();
  }, [overlayN]);

  // The card's height is content-driven (the "Add block" palette lists every type
  // an area allows), so placement has to measure it rather than assume. Layout
  // effect + ResizeObserver: measured before paint, and re-measured when the
  // content changes size — a picker opening inside it, or the pane resizing.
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

  // Esc closes the on-page overlay (when focus is on the admin side).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") overlay.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  // On-page overlay placement — the math lives in lib/overlay-anchor, keyed off
  // the card's MEASURED height (see cardH above).
  const anchor = overlayAnchor({ rect: overlay.rect, ox: overlay.ox, oy: overlay.oy, scale, tx, pane: box, cardW: CARD_W, cardH });
  return (
    <>
      {/* Highlight ring over the element being edited. */}
      <div
        className="pointer-events-none absolute z-10 rounded-xs ring-2 ring-accent"
        style={anchor.ring}
        aria-hidden
      />
      {/* The anchored editor card (unscaled admin UI). */}
      <Surface
        ref={cardRef}
        tabIndex={-1}
        elevation={2}
        radius="lg"
        // flex column + overflow-hidden so the maxHeight actually binds:
        // whatever the card holds gives up its own height and scrolls
        // inside, rather than running off the bottom of the pane.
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
