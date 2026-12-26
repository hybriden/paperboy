import { useEffect, useState } from "react";
import { pingMessage } from "@paperboycms/preview/protocol";
import { isPreviewActivity } from "../../lib/preview-origin.js";

interface BridgeHintInput {
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  targetOrigin: string | null;
  frameLoaded: boolean;
  viewKey: string;
  postToPreview: (message: unknown) => void;
}

/**
 * Did the preview actually load? A frontend that refuses framing
 * (`frame-ancestors 'none'` or `X-Frame-Options: DENY`) renders an EMPTY iframe and
 * reports only a console error the editor never sees — so the pane looked broken
 * with no explanation. We can't read a cross-origin frame to check, and no error
 * event fires, so this infers it from silence: @paperboycms/preview posts
 * `paperboy:preview-ready` on load, and if nothing arrives we show an actionable
 * hint ALONGSIDE the iframe rather than replacing it (the frontend may simply not
 * run the bridge, in which case the preview is fine and the hint is just advice).
 */
export function useBridgeHint({ frameRef, targetOrigin, frameLoaded, viewKey, postToPreview }: BridgeHintInput) {
  // Both verdicts belong to ONE framed view: a reload or navigation starts over.
  const [seenView, setSeenView] = useState<string | null>(null);
  const [quietView, setQuietView] = useState<string | null>(null);
  const bridgeSeen = seenView === viewKey;
  const quiet = quietView === viewKey;
  // The hint is dismissable PER FRONTEND: a preview that renders fine without
  // the bridge would otherwise show it on every visit (reported 2026-08-20 —
  // the hint sat under a perfectly working preview).
  const hintKey = `pb-preview-hint-dismissed:${targetOrigin}`;
  const [dismissedOrigin, setDismissedOrigin] = useState<string | null>(null);
  const hintDismissed = targetOrigin !== null && (dismissedOrigin === targetOrigin || Boolean(localStorage.getItem(hintKey)));
  const dismissHint = () => {
    if (targetOrigin) localStorage.setItem(hintKey, "1");
    setDismissedOrigin(targetOrigin);
  };
  useEffect(() => {
    // ANY valid bridge message counts as proof of life, not just preview-ready —
    // the hint below must only ever appear when the frame is truly silent.
    const onReady = (e: MessageEvent) => {
      if (isPreviewActivity(e, targetOrigin, frameRef.current?.contentWindow, e.data)) setSeenView(viewKey);
    };
    window.addEventListener("message", onReady);
    return () => window.removeEventListener("message", onReady);
  }, [targetOrigin, frameRef, viewKey]);
  useEffect(() => {
    const t = setTimeout(() => setQuietView(viewKey), 4000);
    return () => clearTimeout(t);
  }, [viewKey]);
  // ASK the frame instead of only listening for its one-shot init announcement:
  // any reset above (or an iframe that was already loaded when this pane
  // mounted) otherwise leaves us waiting for a message that never repeats, and
  // the hint below appears over a working preview (reported 2026-08-20 and
  // again 2026-08-22). A bridge ≥0.3.2 answers every ping with preview-ready;
  // older ones ignore it and are still caught by the listener above.
  useEffect(() => {
    if (bridgeSeen || !targetOrigin) return;
    const probe = () => postToPreview(pingMessage());
    probe();
    const id = setInterval(probe, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeSeen, targetOrigin, frameLoaded, viewKey]);
  return { silent: quiet && !bridgeSeen, hintDismissed, dismissHint };
}
