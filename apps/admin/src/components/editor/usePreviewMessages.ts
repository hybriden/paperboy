import { useEffect, useRef } from "react";
import { parsePreviewMessage } from "@paperboycms/preview/protocol";
import { isFromPreviewFrame, previewOrigin } from "../../lib/preview-origin.js";
import { handlePreviewMessage, type PreviewMessageContext, type PreviewSessionState } from "./preview-message-handlers.js";

interface PreviewMessagesInput extends Omit<PreviewMessageContext, "later"> {
  previewFrameRef: React.RefObject<HTMLIFrameElement | null>;
  site: { previewBaseUrl: string } | undefined;
  session: PreviewSessionState;
}

export function usePreviewMessages({ previewFrameRef, site, session, ...context }: PreviewMessagesInput) {
  const { type, types } = context;
  const { externalPreview, standalone, canEdit, opeMode } = session;
  // Assigned in an effect, not during render: React may replay or discard a
  // render, and the handler that reads this fires post-commit anyway.
  // Permissions are session-stable, the ref just keeps canEdit honest: the
  // listener's effect doesn't re-run on user changes.
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = { externalPreview, standalone, canEdit, opeMode };
  }, [externalPreview, standalone, canEdit, opeMode]);

  // Visual on-page editing: the preview iframe posts which field/block was
  // clicked. In INSPECT mode → switch to its tab and scroll/focus the sidebar
  // field (classic). In EDIT mode → open an anchored overlay editor on the page
  // (paperboy:rect keeps the anchor tracking page scroll/resize).
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      // Only the preview iframe may drive this handler. `paperboy:drop` below
      // appends a block and lets autosave commit it, so an unauthenticated handler
      // is a content-write primitive running under the editor's own session — CSRF
      // can't see it, and frame-ancestors doesn't apply because any page can
      // window.open() the admin and postMessage into the handle it gets back.
      // Fails closed: unknown preview origin or no mounted frame → accept
      // nothing. The origin alone is the customer's PUBLIC site, so the sender
      // must also be the preview iframe's own window.
      if (!isFromPreviewFrame(e, previewOrigin(site), previewFrameRef.current?.contentWindow)) return;
      const parsed = parsePreviewMessage(e.data);
      if (!parsed) return; // unknown/garbage (and forward-compat: future message types)
      handlePreviewMessage({ ...context, later }, sessionRef.current, parsed);
    }
    // Timers spawned by onMessage (the scroll-into-view poll + the flash reset)
    // are tracked so unmount clears them — otherwise a late timer touches DOM the
    // remounted panel replaced (react effect-needs-cleanup).
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      for (const t of timers) clearTimeout(t);
    };
    // previewBaseUrl is in the deps so the origin check can't keep trusting a
    // stale origin after Settings → General changes the preview host; `types` so
    // block-field resolution never runs against a stale type list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, types, site?.previewBaseUrl]);
}
