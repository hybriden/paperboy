import { useEffect, useRef, useState } from "react";
import type { FieldDef } from "@paperboy/shared";
import { rectMessage } from "@paperboycms/preview/protocol";
import type { BlockPath } from "../../lib/block-path.js";
import { previewOrigin } from "../../lib/preview-origin.js";
import type { FocusedField, LivePatch, PbRect } from "../preview/types.js";
import { asText } from "./as-text.js";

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
  const [propFocus, setPropFocus] = useState<FocusedField | null>(null);
  const propCounter = useRef(0);
  const [ope, setOpe] = useState<OpenOverlay | null>(null);
  const opeRef = useRef<OpenOverlay | null>(null);
  useEffect(() => { opeRef.current = ope; }, [ope]);
  const opeDirtyRef = useRef(false);
  const [livePatch, setLivePatch] = useState<LivePatch | null>(null);
  const livePatchCounter = useRef(0);
  const activeFieldRef = useRef<string | null>(null);
  const activateProp = (e: React.FocusEvent | React.MouseEvent) => {
    const el = e.target instanceof Element ? e.target.closest("[data-pb-prop]") : null;
    const field = el?.getAttribute("data-pb-prop");
    if (!field) return;
    const bi = el?.getAttribute("data-pb-prop-block");
    const blockIndex = bi != null ? Number(bi) : undefined;
    // Why: Setting state in the capture phase re-renders the field mid-click and swallows the click on checkboxes; a microtask is too early.
    const key = `${field}@${bi ?? ""}`;
    if (key === activeFieldRef.current) return;
    activeFieldRef.current = key;
    requestAnimationFrame(() => setPropFocus({ field, blockIndex, n: ++propCounter.current }));
  };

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
          // Why: The frame may be torn down while the overlay closes, and then there is no highlight left to clear.
        }
      }
    }
    if (opeDirtyRef.current) {
      opeDirtyRef.current = false;
      setPreviewRefresh((n) => n + 1);
    }
  }

  function pushLivePatch(fieldDef: FieldDef, value: unknown, blockIndex?: number) {
    if (fieldDef.type === "text" || fieldDef.type === "number") {
      setLivePatch({ field: fieldDef.name, text: asText(value), blockIndex, n: ++livePatchCounter.current });
    } else if (fieldDef.type === "richtext") {
      void import("../../lib/richtextHtml.js").then(({ richTextHtml }) => {
        const html = richTextHtml(value);
        if (html != null) setLivePatch({ field: fieldDef.name, html, blockIndex, n: ++livePatchCounter.current });
      });
    }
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
    // Why: Reloading while the overlay is open would pull the page away mid-typing, so the reload waits until it closes.
    if (opeRef.current) opeDirtyRef.current = true;
    else setPreviewRefresh((n) => n + 1);
  }

  return { ope, livePatch, propFocus, previewRefresh, activateProp, closeOpe, pushLivePatch, patchLiveText, openOverlay, moveOverlay, currentOverlay, refreshAfterSave };
}
