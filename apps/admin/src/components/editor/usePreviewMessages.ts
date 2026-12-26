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
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = { externalPreview, standalone, canEdit, opeMode };
  }, [externalPreview, standalone, canEdit, opeMode]);

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      // Why: An accepted drop is autosaved with the editor's session, and any page can post here, so only the preview iframe's window is trusted.
      if (!isFromPreviewFrame(e, previewOrigin(site), previewFrameRef.current?.contentWindow)) return;
      const parsed = parsePreviewMessage(e.data);
      if (!parsed) return;
      handlePreviewMessage({ ...context, later }, sessionRef.current, parsed);
    }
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
    // Why: Without previewBaseUrl in the deps the origin check would keep trusting the old host after the setting changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, types, site?.previewBaseUrl]);
}
