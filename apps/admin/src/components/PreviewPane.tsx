import { useEffect, useState } from "react";
import { dragEndMessage, dragSourceMessage, focusMessage, patchMessage } from "@paperboycms/preview/protocol";
import { BridgeHint } from "./preview/BridgeHint.js";
import { DropCatcher } from "./preview/DropCatcher.js";
import { OverlayCard } from "./preview/OverlayCard.js";
import { PreviewBar } from "./preview/PreviewBar.js";
import { sitePath } from "./preview/preview-url.js";
import type { FocusedField, LivePatch, PreviewMode, PreviewOverlay } from "./preview/types.js";
import { useBridgeHint } from "./preview/useBridgeHint.js";
import { usePreviewSource } from "./preview/usePreviewSource.js";
import { type Device, useStageScale } from "./preview/useStageScale.js";

export { blockPreviewPath, isStandaloneUrl, publicSiteUrl } from "./preview/preview-url.js";
export { PREVIEW_USEFUL_MAX } from "./preview/useStageScale.js";
export type { PbRect, PreviewMode } from "./preview/types.js";

export function PreviewPane({
  frameRef,
  locale,
  urlPath,
  documentId,
  kind,
  refreshSignal = 0,
  focusField,
  mode = "inspect",
  overlay,
  livePatch,
  toolbarExtra,
  extraQuery = "",
}: {
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  locale: string;
  urlPath: string | null;
  documentId?: string;
  kind?: string;
  refreshSignal?: number;
  focusField?: FocusedField | null;
  mode?: PreviewMode;
  overlay?: PreviewOverlay | null;
  livePatch?: LivePatch | null;
  toolbarExtra?: React.ReactNode;
  extraQuery?: string;
}) {
  const [device, setDevice] = useState<Device>("desktop");
  const [nonce, setNonce] = useState(0);
  const reload = nonce + refreshSignal;
  const { src, targetOrigin, isStart, unavailableReason } = usePreviewSource({ locale, urlPath, documentId, reload, extraQuery });
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const frameLoaded = src !== null && loadedSrc === src;
  const postToPreview = (message: unknown): void => {
    if (!targetOrigin || !frameLoaded) return;
    frameRef.current?.contentWindow?.postMessage(message, targetOrigin);
  };
  useEffect(() => {
    if (focusField?.field) postToPreview(focusMessage(focusField.field, { blockIndex: focusField.blockIndex }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusField, targetOrigin]);
  // Why: A cross-origin iframe never receives the parent's drag events, so an overlay catches them and forwards the pointer.
  const [drag, setDrag] = useState<{ payload: unknown } | null>(null);
  const viewKey = JSON.stringify([reload, device, urlPath, locale]);
  const { silent, hintDismissed, dismissHint } = useBridgeHint({ frameRef, targetOrigin, frameLoaded, viewKey, postToPreview });
  useEffect(() => {
    const onStart = (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      const payload: unknown = e.detail;
      setDrag({ payload });
      postToPreview(dragSourceMessage(payload));
    };
    const onEnd = () => {
      setDrag(null);
      postToPreview(dragEndMessage());
    };
    window.addEventListener("pb:dragsource", onStart);
    window.addEventListener("pb:dragend", onEnd);
    return () => {
      window.removeEventListener("pb:dragsource", onStart);
      window.removeEventListener("pb:dragend", onEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetOrigin]);
  useEffect(() => {
    if (livePatch?.field) {
      postToPreview(patchMessage(livePatch.field, { text: livePatch.text, html: livePatch.html }, { blockIndex: livePatch.blockIndex }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePatch, targetOrigin]);
  const { stageRef, box, target, scale, tx, innerH } = useStageScale(device);

  return (
    <div className="flex h-full flex-col">
      <PreviewBar
        device={device}
        setDevice={setDevice}
        onRefresh={() => setNonce((n) => n + 1)}
        toolbarExtra={toolbarExtra}
        target={target}
        scale={scale}
        mode={mode}
        location={`/${locale}${sitePath(isStart, urlPath)}`}
      />
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden bg-canvas">
        {kind === "page" && !urlPath && !isStart ? (
          <div className="grid h-full place-items-center p-6 text-center">
            <div className="max-w-xs text-sm text-muted">
              <p className="font-medium text-fg">No URL yet</p>
              <p className="mt-1">Give this page a URL segment (the chip next to the name) to preview it on the site.</p>
            </div>
          </div>
        ) : (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: target,
            height: innerH,
            transform: `translate(${tx}px, 0) scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {src ? (
            <>
            <iframe
              key={device}
              ref={frameRef}
              title="Content preview"
              src={src}
              onLoad={() => setLoadedSrc(src)}
              // Why: Top navigation is withheld so a compromised preview site cannot send the admin to a phishing page.
              // oxlint-disable-next-line react/iframe-missing-sandbox -- the framed site runs on its own origin, not the admin's, so it cannot reach out and lift this sandbox
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"
              className="border border-line bg-white shadow-panel"
              style={{ width: "100%", height: "100%", border: 0 }}
            />
            {silent && targetOrigin && (
              <BridgeHint targetOrigin={targetOrigin} urlPath={urlPath} hintDismissed={hintDismissed} dismissHint={dismissHint} />
            )}
            </>
          ) : (
            <div className="flex h-full items-center justify-center border border-line bg-panel p-6 text-center text-sm text-muted">
              {unavailableReason}
            </div>
          )}
        </div>
        )}
        {drag && (
          <DropCatcher
            payload={drag.payload}
            stageRef={stageRef}
            tx={tx}
            scale={scale}
            postToPreview={postToPreview}
            onDropped={() => setDrag(null)}
          />
        )}
        {overlay && <OverlayCard overlay={overlay} scale={scale} tx={tx} box={box} />}
      </div>
    </div>
  );
}
