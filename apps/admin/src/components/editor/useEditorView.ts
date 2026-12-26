import { useState } from "react";
import type { ContentTypeDef } from "@paperboy/shared";

export type EditorView = "props" | "split" | "onpage";

export type EditorViewState = ReturnType<typeof useEditorView>;

interface EditorViewInput {
  type: ContentTypeDef | undefined;
  borrowsPage: boolean;
  closeOverlay: () => void;
}

export function useEditorView({ type, borrowsPage, closeOverlay }: EditorViewInput) {
  const [view, setViewState] = useState<EditorView>(() => {
    try {
      const v = localStorage.getItem("pb-editor-view");
      if (v === "props" || v === "split" || v === "onpage") return v;
      if (localStorage.getItem("pb-show-preview") === "1") {
        return localStorage.getItem("pb-preview-mode") === "edit" ? "onpage" : "split";
      }
      return "props";
    } catch { return "props"; }
  });
  // Why: A remembered on-page view once hid a Form's builder entirely, so for blocks it only applies when picked here.
  const [blockOnPage, setBlockOnPage] = useState(false);
  const setView = (next: EditorView) => {
    setViewState(next);
    setBlockOnPage(next === "onpage");
    if (next !== "onpage") closeOverlay();
    try { localStorage.setItem("pb-editor-view", next); } catch { /* Why: Storage can be blocked, and then the view is just not remembered. */ }
  };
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
