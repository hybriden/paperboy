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
  /** The preview iframe. Owned by the Editor, which authenticates inbound
   *  bridge messages against this frame's window (lib/preview-origin). */
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  locale: string;
  urlPath: string | null;
  documentId?: string;
  /** Content kind — a PAGE with no urlPath has nothing to preview (see below). */
  kind?: string;
  refreshSignal?: number;
  focusField?: FocusedField | null;
  /** inspect = click focuses the sidebar field (classic); edit = on-page overlay. */
  mode?: PreviewMode;
  overlay?: PreviewOverlay | null;
  livePatch?: LivePatch | null;
  /** Extra toolbar content (e.g. the borrowed-page picker when a block
   *  previews on a page that uses it). */
  toolbarExtra?: React.ReactNode;
  /** Appended to the framed URL, e.g. `&pbab=12:b` to force an A/B version. */
  extraQuery?: string;
}) {
  const [device, setDevice] = useState<Device>("desktop");
  const [nonce, setNonce] = useState(0);
  // Reload the iframe whenever the editor saves (near-live preview) or on Refresh.
  const reload = nonce + refreshSignal;
  const { src, targetOrigin, isStart, unavailableReason } = usePreviewSource({ locale, urlPath, documentId, reload, extraQuery });
  // Until the frame's load event, contentWindow is the initial about:blank
  // (admin-origin), so posting would only throw target-origin console errors —
  // on first mount AND on every autosave reload.
  // Tracked per URL, so every navigation restarts the not-yet-loaded window.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const frameLoaded = src !== null && loadedSrc === src;
  const postToPreview = (message: unknown): void => {
    if (!targetOrigin || !frameLoaded) return;
    frameRef.current?.contentWindow?.postMessage(message, targetOrigin);
  };
  // Editor → preview: when a property is focused, scroll to + highlight its region.
  useEffect(() => {
    if (focusField?.field) postToPreview(focusMessage(focusField.field, { blockIndex: focusField.blockIndex }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusField, targetOrigin]);
  // Dragging a shared block from the Assets pane: a CROSS-ORIGIN preview iframe
  // never receives the parent's drag events, so we show an overlay over the
  // preview that catches the drag in the admin, then forward the pointer (in the
  // iframe's own coords) so the bridge can hit-test the content area under it.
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
  // Editor → preview: live-update the clicked field's rendered content so the
  // page reflects overlay typing WITHOUT a full iframe reload.
  useEffect(() => {
    if (livePatch?.field) {
      postToPreview(patchMessage(livePatch.field, { text: livePatch.text, html: livePatch.html }, { blockIndex: livePatch.blockIndex }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [livePatch, targetOrigin]);
  const { stageRef, box, target, scale, tx, innerH } = useStageScale(device);

  return (
    <div className="flex h-full flex-col">
      {/* ONE bar over the frame: device, refresh, the frame's size, and the
          state. The "viewing drafts" state stays (a correctness signal, not a
          hint) but as text at the bar's end, not a banner of its own: a strip
          that never changes becomes furniture. On-page mode keeps its short
          instruction, because that mode is entered deliberately. */}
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
          // A page without a URL segment resolves to NOTHING on the site —
          // loading the iframe would show some other page (e.g. its parent).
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
              // The preview frames the site's OWN (cross-origin) frontend. Sandbox
              // it so a compromised preview target can't navigate the admin's top
              // frame (editor phishing). allow-same-origin is required for the
              // frontend's own cookies/hydration; the cross-origin barrier means
              // this can't be used to self-unsandbox. allow-popups + -to-escape +
              // allow-forms keep preview links and Form-block test-submits working;
              // allow-top-navigation is deliberately withheld — that is the point.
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
