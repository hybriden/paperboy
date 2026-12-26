import { useEffect, useRef, useState } from "react";
import type { FieldDef } from "@paperboy/shared";
import { rectMessage } from "@paperboycms/preview/protocol";
import type { BlockPath } from "../../lib/block-path.js";
import { previewOrigin } from "../../lib/preview-origin.js";
import type { FocusedField, LivePatch, PbRect } from "../preview/types.js";
import { asText } from "./as-text.js";

// The open overlay: which field, anchored where. `rect` is the element's
// bridge-reported rect; `ox`/`oy` is the CLICK offset within the element, so
// the card opens where the editor clicked — a 2000px-tall richtext body
// would otherwise anchor the card at its far-away bottom edge.
// `block` scopes the overlay to a field INSIDE a content-area block instance
// (absent → a page-level field, the classic case).
export interface OpenOverlay {
  field: string;
  rect: PbRect;
  ox: number;
  oy: number;
  n: number;
  block?: { area: string; index: number };
  add?: true;
  index?: number | null;
  path?: BlockPath;
}

export type OnPageEditing = ReturnType<typeof useOnPageEditing>;

interface OnPageEditingInput {
  previewFrameRef: React.RefObject<HTMLIFrameElement | null>;
  site: { previewBaseUrl: string } | undefined;
}

export function useOnPageEditing({ previewFrameRef, site }: OnPageEditingInput) {
  const [previewRefresh, setPreviewRefresh] = useState(0);
  // Editor → preview sync: focusing/clicking a property highlights its region in
  // the preview. The counter re-triggers even when the same field is re-focused.
  const [propFocus, setPropFocus] = useState<FocusedField | null>(null);
  const propCounter = useRef(0);
  const [ope, setOpe] = useState<OpenOverlay | null>(null);
  const opeRef = useRef<OpenOverlay | null>(null);
  useEffect(() => { opeRef.current = ope; }, [ope]);
  // Saves that happened while the overlay was open (reload deferred to close).
  const opeDirtyRef = useRef(false);
  // Live patch for the page DOM (no reload while typing in the overlay).
  const [livePatch, setLivePatch] = useState<LivePatch | null>(null);
  const livePatchCounter = useRef(0);
  const activeFieldRef = useRef<string | null>(null);
  const activateProp = (e: React.FocusEvent | React.MouseEvent) => {
    const el = e.target instanceof Element ? e.target.closest("[data-pb-prop]") : null;
    const field = el?.getAttribute("data-pb-prop");
    if (!field) return;
    // A field row inside a block card also carries the block's index, so the
    // preview highlight lands on THAT block's field, not the first name match.
    const bi = el?.getAttribute("data-pb-prop-block");
    const blockIndex = bi != null ? Number(bi) : undefined;
    // Defer to the NEXT FRAME (not a microtask, which still flushes mid-click
    // sequence): running setPropFocus synchronously in the capture phase
    // re-renders the field between a click's mousedown/focus and its click,
    // which swallows the click on controlled inputs — a boolean checkbox would
    // never toggle. Also skip when the field is unchanged so re-focusing the
    // same field (e.g. clicking a checkbox already focused) issues no re-render.
    const key = `${field}@${bi ?? ""}`;
    if (key === activeFieldRef.current) return;
    activeFieldRef.current = key;
    requestAnimationFrame(() => setPropFocus({ field, blockIndex, n: ++propCounter.current }));
  };

  // Close the on-page overlay; if anything was saved while it was open, do the
  // deferred preview reload now (the bridge restores the scroll position).
  function closeOpe() {
    const active = opeRef.current;
    setOpe(null);
    if (active) {
      const win = previewFrameRef.current?.contentWindow;
      const origin = previewOrigin(site);
      if (win && origin) {
        try {
          win.postMessage(
            rectMessage(active.field, null, {
              blockIndex: active.block?.index ?? null,
            }),
            origin,
          );
        } catch {
          // frame teardown race
        }
      }
    }
    if (opeDirtyRef.current) {
      opeDirtyRef.current = false;
      setPreviewRefresh((n) => n + 1);
    }
  }

  // Overlay typing → live DOM patch in the preview (text swaps directly;
  // richtext renders to HTML via a lazily-loaded TipTap serializer chunk).
  function pushLivePatch(fieldDef: FieldDef, value: unknown, blockIndex?: number) {
    if (fieldDef.type === "text" || fieldDef.type === "number") {
      setLivePatch({ field: fieldDef.name, text: asText(value), blockIndex, n: ++livePatchCounter.current });
    } else if (fieldDef.type === "richtext") {
      void import("../../lib/richtextHtml.js").then(({ richTextHtml }) => {
        const html = richTextHtml(value);
        if (html != null) setLivePatch({ field: fieldDef.name, html, blockIndex, n: ++livePatchCounter.current });
      });
    }
    // Other types: no in-place patch — the deferred reload on close reconciles.
  }

  function patchLiveText(field: string, text: string) {
    setLivePatch({ field, text, n: ++livePatchCounter.current });
  }

  function openOverlay(next: Omit<OpenOverlay, "n">) {
    setOpe({ ...next, n: ++propCounter.current });
  }

  function moveOverlay(rect: PbRect) {
    setOpe((prev) => (prev ? { ...prev, rect } : prev));
  }

  const currentOverlay = () => opeRef.current;

  function refreshAfterSave() {
    // Reload the preview with the saved draft — but NOT while an on-page
    // overlay is open (the reload would yank the page out from under the
    // editor mid-typing; live patches keep it current, and the deferred
    // reload reconciles on overlay close).
    if (opeRef.current) opeDirtyRef.current = true;
    else setPreviewRefresh((n) => n + 1);
  }

  return { ope, livePatch, propFocus, previewRefresh, activateProp, closeOpe, pushLivePatch, patchLiveText, openOverlay, moveOverlay, currentOverlay, refreshAfterSave };
}
