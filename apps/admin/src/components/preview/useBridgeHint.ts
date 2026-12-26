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

export function useBridgeHint({ frameRef, targetOrigin, frameLoaded, viewKey, postToPreview }: BridgeHintInput) {
  const [seenView, setSeenView] = useState<string | null>(null);
  const [quietView, setQuietView] = useState<string | null>(null);
  const bridgeSeen = seenView === viewKey;
  const quiet = quietView === viewKey;
  const hintKey = `pb-preview-hint-dismissed:${targetOrigin}`;
  const [dismissedOrigin, setDismissedOrigin] = useState<string | null>(null);
  const hintDismissed = targetOrigin !== null && (dismissedOrigin === targetOrigin || Boolean(localStorage.getItem(hintKey)));
  const dismissHint = () => {
    if (targetOrigin) localStorage.setItem(hintKey, "1");
    setDismissedOrigin(targetOrigin);
  };
  useEffect(() => {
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
  // Why: The frame's ready message is sent once and can be missed, so it is asked, or the hint covers a working preview.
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
