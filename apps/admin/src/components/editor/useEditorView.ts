import { useState } from "react";
import type { ContentTypeDef } from "@paperboy/shared";

/** The Episerver-style editor views: form only / side-by-side / on-page edit. */
export type EditorView = "props" | "split" | "onpage";

export type EditorViewState = ReturnType<typeof useEditorView>;

interface EditorViewInput {
  type: ContentTypeDef | undefined;
  borrowsPage: boolean;
  closeOverlay: () => void;
}

export function useEditorView({ type, borrowsPage, closeOverlay }: EditorViewInput) {
  // Editor view — the Episerver-style trio. Persisted so it survives
  // re-renders/remounts (e.g. toggling a side pane remounts the editor):
  //   props   = all-properties form only
  //   split   = form + live preview side by side (click preview → focus field)
  //   onpage  = full-width preview, click an element → edit it in place
  const [view, setViewState] = useState<EditorView>(() => {
    try {
      const v = localStorage.getItem("pb-editor-view");
      if (v === "props" || v === "split" || v === "onpage") return v;
      // Migrate the previous two-flag persistence.
      if (localStorage.getItem("pb-show-preview") === "1") {
        return localStorage.getItem("pb-preview-mode") === "edit" ? "onpage" : "split";
      }
      return "props";
    } catch { return "props"; }
  });
  // On-page for a BLOCK only when picked for it here, never from the
  // remembered preference: a Form's standalone render has nothing to click, and
  // a remembered On-page once hid its builder entirely.
  const [blockOnPage, setBlockOnPage] = useState(false);
  const setView = (next: EditorView) => {
    setViewState(next);
    setBlockOnPage(next === "onpage");
    if (next !== "onpage") closeOverlay();
    try { localStorage.setItem("pb-editor-view", next); } catch { /* ignore */ }
  };
  // View capability by document kind. A PAGE frames its own URL. A BLOCK gets
  // Side by side always: the STANDALONE preview route (part of the frontend
  // contract) frames the block on its own — so even an unplaced form previews
  // while it is built — and the toolbar picker can borrow a page that embeds
  // it instead. A GLOBAL edits in the form only. A remembered view coerces
  // (never clobbering the stored preference; the next PAGE restores it).
  //
  // The STANDALONE frame IS this document: the route renders the block without
  // a block marker, so its fields report as the document's own (blockIndex
  // null) and On-page works as on a page (#99). A BORROWED page is READ-ONLY at
  // the bridge: its paperboy:edit/drop coordinates (block indexes, area
  // fields) describe THAT page's render, so routing them into this document
  // would edit the wrong thing. The guard in preview-message-handlers drops them.
  const previewable = type?.kind === "page";
  const blockPreview = type?.kind === "block";
  const effectiveView = resolveView({ view, previewable, blockPreview, onPageBlock: blockOnPage && !borrowsPage });
  const blockFrame = blockPreview && effectiveView !== "props";
  return { view: effectiveView, setView, previewable, blockPreview, blockFrame };
}

function resolveView(v: { view: EditorView; previewable: boolean; blockPreview: boolean; onPageBlock: boolean }): EditorView {
  if (v.previewable) return v.view;
  if (!v.blockPreview || v.view === "props") return "props";
  return v.onPageBlock ? "onpage" : "split";
}
