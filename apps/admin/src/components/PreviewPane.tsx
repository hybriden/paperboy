import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { trimTrailingSlashes } from "@paperboy/shared";
import { DRAG_MIME, dragAtMessage, dragEndMessage, dragSourceMessage, dropAtMessage, focusMessage, patchMessage, pingMessage } from "@paperboycms/preview/protocol";
import { api } from "../lib/api.js";
import { Icon } from "../lib/icons.js";
import { overlayAnchor } from "../lib/overlay-anchor.js";
import { isPreviewActivity, previewOrigin, previewTokenUsable } from "../lib/preview-origin.js";
import { Surface } from "./ui/surface.js";

/**
 * How long before expiry we refresh the preview token. The API mints 15-minute
 * tokens; refreshing at 10 keeps a long editing session from loading a preview with
 * an already-dead token.
 */
const PREVIEW_TOKEN_REFRESH_MS = 10 * 60 * 1000;

/** Fallback web origin for the "View on site" link when no preview URL is
 *  configured in Settings: derive it from the host the admin is loaded on. Only
 *  for that plain published link — the FRAMED preview never uses a guess: its
 *  URL carries the preview token and its origin is trusted for inbound bridge
 *  messages (see lib/preview-origin). */
function fallbackWebUrl(): string {
  const env = import.meta.env.VITE_WEB_URL as string | undefined;
  if (env) return env;
  // 4321 is the Astro starter's dev port. It used to be 8092 (apps/web), but
  // that is opt-in now, so guessing it would frame a port nothing serves.
  if (typeof window !== "undefined") return `${window.location.protocol}//${window.location.hostname}:4321`;
  return "http://localhost:4321";
}

/**
 * Public (published) URL of a page on the end-user site. Shared by the preview
 * iframe (which appends the ?pbt=<token> draft param) and the "View on site"
 * shortcut in the publish menu (which opens it as-is — published perspective).
 */
export function publicSiteUrl(
  site: { startPageId: string | null; previewBaseUrl: string } | undefined,
  locale: string,
  urlPath: string | null,
  documentId?: string,
): string {
  const base = trimTrailingSlashes(site?.previewBaseUrl || fallbackWebUrl());
  // The start page is served at the front-end root ("/"), not at its slug path.
  const isStart = !!documentId && site?.startPageId === documentId;
  const path = isStart ? "" : urlPath && urlPath !== "/" ? urlPath : "";
  return `${base}/${encodeURIComponent(locale)}${path}`;
}

/**
 * The frontend's STANDALONE BLOCK PREVIEW contract route (CLAUDE.md, apps/web
 * reference: [locale]/preview/block/[documentId]). One home for the admin's
 * builder (Editor) and detector (the hint below) — drifting apart would
 * silently kill the standalone diagnosis.
 */
export const blockPreviewPath = (documentId: string): string => `/preview/block/${documentId}`;
export const isStandaloneUrl = (urlPath: string | null | undefined): boolean =>
  !!urlPath?.startsWith("/preview/block/");

type Device = "desktop" | "tablet" | "mobile";
// Real viewport widths the page is rendered at; the stage scales them to fit the
// pane (scaled) so "desktop" shows the true desktop layout, not a
// narrow column that trips the site's mobile breakpoints.
const WIDTHS: Record<Device, number> = { desktop: 1280, tablet: 834, mobile: 390 };
/**
 * Desktop is FLUID between two bounds, not a fixed 1280.
 *
 * The floor is the old fixed width, and it is load-bearing: in a narrow
 * side-by-side pane the iframe must never actually BE 500px, or the site renders
 * its mobile layout and the editor reviews the wrong thing. Scaling a 1280
 * render down keeps the desktop layout.
 *
 * The ceiling exists because past roughly here a fluid site is only centring its
 * container in ever-wider empty gutters — rendering at 3800px on an ultrawide
 * previews emptiness and costs everything else on screen. Between the bounds the
 * frame simply fills the pane at 1:1: no upscaling (which would blur), and none
 * of the 32%-of-the-pane dead space the fixed 1280 produced on a 1870px pane
 * (measured 2026-08-23 — collapsing the side panes to make room for the preview
 * made the waste worse, which is backwards).
 */
const DESKTOP_MIN = WIDTHS.desktop;
/** Exported: the editor sizes the form/preview split against the same number,
 *  so "the preview stops growing here" is stated once. */
export const PREVIEW_USEFUL_MAX = 1920;
// Real device viewport heights so `100vh` sections look right (not inflated).
const HEIGHTS: Record<Device, number> = { desktop: 860, tablet: 1112, mobile: 844 };

/** Element rect inside the iframe's viewport (CSS px, pre-scale). */
export interface PbRect { x: number; y: number; w: number; h: number }
export type PreviewMode = "inspect" | "edit";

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
  focusField?: { field: string; blockIndex?: number; n: number } | null;
  /** inspect = click focuses the sidebar field (classic); edit = on-page overlay. */
  mode?: PreviewMode;
  /** Anchored on-page editor: rect + click offset from the bridge, content from
   *  Editor. The card opens at the CLICK point (ox/oy within the element) — a
   *  very tall element would otherwise push it out of sight. `n` is bumped per
   *  open: focus moves into the card once per open, not on every reflow. */
  overlay?: { rect: PbRect; ox: number; oy: number; content: React.ReactNode; onClose: () => void; label?: string; n: number } | null;
  /** Live DOM patch for the page (text/html swap, no reload) — keyed by n. */
  livePatch?: { field: string; text?: string; html?: string; blockIndex?: number; n: number } | null;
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
  // Preview origin is configured in Settings → General; nothing is framed until
  // it is known.
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  // Every post below is addressed to THIS origin, never "*": a wildcard would
  // deliver draft content (patchMessage carries the rendered field html) to
  // whatever the iframe currently holds — and an editor clicking an external link
  // inside the preview is enough to make that a third party. Null = unknown
  // origin, in which case we post nothing rather than broadcasting.
  const targetOrigin = previewOrigin(site.data);
  const isStart = !!documentId && site.data?.startPageId === documentId;
  const path = isStart ? "" : urlPath && urlPath !== "/" ? urlPath : "";
  // Load the page directly with a ?pbt=<token> preview param (no /api/draft
  // redirect, no Secure cookie) — works over plain HTTP and any host. The token is
  // minted per session by the API; a cross-origin iframe can't rely on cookies,
  // which is why this rides in the query string at all.
  // The token lives 15 minutes (PREVIEW_TOKEN_TTL_MS). It must be FRESH whenever
  // we frame a page: an expired one makes the frontend render published content
  // with no bridge, which reads exactly like "this frontend has no bridge" (see
  // previewTokenUsable). So refetch in the background too — a tab left idle
  // otherwise wakes up holding a dead token — and always on mount/focus.
  const previewToken = useQuery({
    queryKey: ["preview-token"],
    queryFn: ({ signal }) => api.previewToken(signal),
    refetchInterval: PREVIEW_TOKEN_REFRESH_MS,
    refetchIntervalInBackground: true,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    staleTime: 0,
    retry: false,
  });
  // A dead token is worse than none: it silently downgrades the preview to the
  // published page. Render "Preparing preview…" for the moment a refetch takes.
  const usableToken = previewTokenUsable(previewToken.data?.expiresAt) ? previewToken.data : undefined;
  const lastMintRef = useRef(0);
  useEffect(() => {
    if (!previewToken.data || usableToken) return;
    // Mint a live one — but SCHEDULE it behind a cooldown rather than bailing
    // out: if the token still reads as dead (clock skew between API and
    // browser) the deps stop changing, so an early return would strand the
    // pane on "Preparing preview…" until the next interval. One mint per 5s.
    const wait = Math.max(0, 5000 - (Date.now() - lastMintRef.current));
    const t = setTimeout(() => {
      lastMintRef.current = Date.now();
      void previewToken.refetch();
    }, wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewToken.data, usableToken]);
  // Never framed against a guessed host: targetOrigin is null until the site
  // query resolves (the token query can win that race) and when no preview URL
  // is configured — and this URL carries the token.
  // Keep the token already in the frame's URL while it is usable: every fresh
  // mint (mount, focus, interval) changed src and reloaded the whole page, a
  // full server render on the frontend for nothing.
  const [framedToken, setFramedToken] = useState(usableToken);
  if (framedToken !== usableToken && !previewTokenUsable(framedToken?.expiresAt)) setFramedToken(usableToken);
  const src = framedToken && targetOrigin
    ? `${publicSiteUrl(site.data, locale, urlPath, documentId)}?pbt=${encodeURIComponent(framedToken.token)}${framedToken.site ? `&pbs=${encodeURIComponent(framedToken.site)}` : ""}&n=${reload}${extraQuery}`
    : null;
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
  // Both verdicts belong to ONE framed view: a reload or navigation starts over.
  const viewKey = JSON.stringify([reload, device, urlPath, locale]);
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
  useEffect(() => {
    const onStart = (e: Event) => {
      const payload = (e as CustomEvent).detail;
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
  // The card is a dialog, so it takes focus when it opens: the field itself when
  // one is mounted, else the first control that isn't Close, else the card.
  const cardRef = useRef<HTMLDivElement>(null);
  const overlayN = overlay?.n;
  useEffect(() => {
    if (overlayN == null) return;
    const card = cardRef.current;
    const control =
      card?.querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"]') ??
      card?.querySelector<HTMLElement>('button:not([aria-label="Close"])');
    (control ?? card)?.focus();
  }, [overlayN]);

  // The card's height is content-driven (the "Add block" palette lists every type
  // an area allows), so placement has to measure it rather than assume. Layout
  // effect + ResizeObserver: measured before paint, and re-measured when the
  // content changes size — a picker opening inside it, or the pane resizing.
  const [cardH, setCardH] = useState(0);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) {
      setCardH(0);
      return;
    }
    const measure = () => setCardH(card.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(card);
    return () => ro.disconnect();
  }, [overlayN]);

  // Esc closes the on-page overlay (when focus is on the admin side).
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") overlay.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  // Measure the stage so we can scale the fixed-width viewport down to fit.
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  // Fit the device viewport to the pane WIDTH (the dimension that matters for a
  // desktop layout), then make the iframe tall enough to FILL the pane height so
  // there's no empty gap — the page scrolls inside the iframe. For tablet/mobile
  // (taller than the pane) we also cap by height so the whole device shows.
  const pad = 16;
  const vh = HEIGHTS[device];
  // Tablet and mobile emulate a device viewport (fixed width, scaled to fit).
  // Desktop is a fluid canvas: it takes the pane's width, bounded.
  const target =
    device === "desktop"
      ? Math.round(Math.min(PREVIEW_USEFUL_MAX, Math.max(DESKTOP_MIN, box.w ? box.w - pad : DESKTOP_MIN)))
      : WIDTHS[device];
  const widthScale = box.w ? (box.w - pad) / target : 1;
  const fitScale = box.w && box.h ? Math.min((box.w - pad) / target, (box.h - pad) / vh) : 1;
  const scale = Math.max(0.1, Math.min(1, device === "desktop" ? widthScale : fitScale));
  const scaledW = target * scale;
  const tx = Math.max(0, (box.w - scaledW) / 2);
  // Desktop fills the pane height (scroll inside); tablet/mobile keep their real height.
  const innerH = device === "desktop" && scale ? box.h / scale : vh;

  // On-page overlay placement — the math lives in lib/overlay-anchor, keyed off
  // the card's MEASURED height (see cardH below).
  const CARD_W = 380;
  const anchor = overlay
    ? overlayAnchor({ rect: overlay.rect, ox: overlay.ox, oy: overlay.oy, scale, tx, pane: box, cardW: CARD_W, cardH })
    : null;

  return (
    <div className="flex h-full flex-col">
      {/* ONE bar over the frame: device, refresh, the frame's size, and the
          state. The "viewing drafts" state stays (a correctness signal, not a
          hint) but as text at the bar's end, not a banner of its own: a strip
          that never changes becomes furniture. On-page mode keeps its short
          instruction, because that mode is entered deliberately. */}
      <div className="flex items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
        <div className="flex rounded-(--radius) bg-line/70 p-0.5" role="group" aria-label="Preview size">
          {(["desktop", "tablet", "mobile"] as Device[]).map((d) => (
            <button key={d} aria-pressed={device === d} className={`rounded-[calc(var(--radius)-2px)] px-2.5 py-0.5 text-sm capitalize ${device === d ? "bg-panel font-medium text-fg shadow-panel" : "text-muted hover:text-fg"}`}
              onClick={() => setDevice(d)}>{d}</button>
          ))}
        </div>
        <button type="button" className="btn-ghost p-1.5" aria-label="Refresh preview" title="Refresh preview" onClick={() => setNonce((n) => n + 1)}><Icon.Refresh width={15} height={15} /></button>
        {toolbarExtra}
        <span className="tnum hidden whitespace-nowrap text-xs text-muted min-[1500px]:inline">{target}px · {Math.round(scale * 100)}%</span>
        <span role="status" className={`ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs ${mode === "edit" ? "text-muted" : "font-medium text-draft"}`}>
          <span className={`h-2 w-2 rounded-full ${mode === "edit" ? "bg-accent" : "bg-draft"}`} />
          {mode === "edit" ? "On-page editing: click an element to edit it" : "Showing drafts"}
        </span>
        <span className="hidden min-w-0 truncate text-xs text-muted min-[1500px]:inline">/{locale}{path}</span>
      </div>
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
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"
              className="border border-line bg-white shadow-panel"
              style={{ width: "100%", height: "100%", border: 0 }}
            />
            {/* The standalone paragraph escapes the dismissal: dismissing was a
                verdict on "my frontend has no bridge, fine" — a missing contract
                ROUTE is a different failure, and hiding its diagnosis leaves an
                unexplained empty frame. */}
            {quiet && !bridgeSeen && targetOrigin && hintDismissed && isStandaloneUrl(urlPath) && (
              <div className="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-line bg-panel/95 p-3 text-xs text-muted">
                <strong className="text-fg">This is a standalone block preview</strong> — it needs the frontend contract
                route <code className="font-mono">/{"{locale}"}/preview/block/{"{documentId}"}</code> (see{" "}
                <code className="font-mono">apps/web</code> for the reference implementation). Until the frontend adds
                it, pick a page that uses this block from the toolbar’s preview target instead.
              </div>
            )}
            {quiet && !bridgeSeen && targetOrigin && !hintDismissed && (
              // Advice, not a verdict: the admin CANNOT read a cross-origin frame, so
              // its only proof of life is a paperboy:* postMessage from the
              // @paperboycms/preview bridge. A frontend that renders fine but doesn't
              // run the bridge is indistinguishable from a refused frame — so say so
              // honestly, and let the editor dismiss it per frontend.
              <div className="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-line bg-panel/95 p-3 pr-9 text-xs text-muted">
                <button
                  type="button"
                  className="absolute right-2 top-2 rounded p-1 text-muted hover:bg-line/60 hover:text-fg"
                  aria-label="Dismiss this hint for this frontend"
                  title="Dismiss for this frontend"
                  onClick={dismissHint}
                >
                  <Icon.X width={14} height={14} />
                </button>
                <strong className="text-fg">No response from the preview bridge.</strong>{" "}
                <span className="block">
                  <strong className="text-fg">If the preview shows content above</strong>, everything is fine — your frontend at{" "}
                  <code className="font-mono">{targetOrigin}</code> just isn’t running{" "}
                  <code className="font-mono">@paperboycms/preview</code>, which powers on-page editing and live
                  updates. Add the bridge to enable those (and this hint goes away), or dismiss this with the ×.
                </span>
                {/* A standalone block frame needs a route the frontend may simply
                    not have yet — that is the likely cause here, so say it first. */}
                {isStandaloneUrl(urlPath) && (
                  <span className="mt-1 block">
                    <strong className="text-fg">This is a standalone block preview</strong> — it needs the frontend
                    contract route <code className="font-mono">/{"{locale}"}/preview/block/{"{documentId}"}</code>{" "}
                    (see <code className="font-mono">apps/web</code> for the reference implementation). Until the
                    frontend adds it, pick a page that uses this block from the toolbar’s preview target instead.
                  </span>
                )}
                <span className="mt-1 block">
                  <strong className="text-fg">If the preview is empty</strong>, the frontend is probably refusing to be
                  framed. It must allow this admin as a frame ancestor — scoped to the framed request, so the public
                  site stays unframable:
                </span>
                <code className="mt-1 block break-all rounded bg-line/50 px-2 py-1 font-mono">
                  {`Content-Security-Policy: frame-ancestors ${window.location.origin}`}
                  <br />
                  {"// only when Sec-Fetch-Dest: iframe — otherwise frame-ancestors 'none'"}
                </code>
                <span className="mt-1 block">
                  and must NOT send <code className="font-mono">X-Frame-Options: DENY</code> (it blocks framing on its
                  own, and can’t express “only the CMS”). Paperboy can’t set headers on another origin — this has to
                  change on the frontend; <code className="font-mono">apps/web/proxy.ts</code> is a working
                  example.
                </span>
              </div>
            )}
            </>
          ) : (
            // Show the SERVER's reason, never a guessed one. This used to hardcode
            // "the server has no PREVIEW_SECRET configured", which became a lie the
            // moment the mint route also started returning 403 for section-scoped
            // roles — telling an Author to go fix a config that is perfectly fine.
            // Both messages are written to be read by the person seeing them.
            <div className="flex h-full items-center justify-center border border-line bg-panel p-6 text-center text-sm text-muted">
              {site.isSuccess && !targetOrigin
                ? "No preview URL is set for this site. Add one under Settings → General to preview drafts here."
                : previewToken.isError
                  ? ((previewToken.error as Error | undefined)?.message ??
                    "Preview isn’t available right now.")
                  : "Preparing preview…"}
            </div>
          )}
        </div>
        )}
        {/* Drop catcher: a cross-origin preview iframe can't receive the parent's
            drag events, so while a block is being dragged we overlay the stage,
            accept the drop here, and forward the pointer (in iframe coords) to
            the bridge to hit-test + insert. Only present during a drag. */}
        {drag && (
          <div
            className="absolute inset-0 z-20"
            style={{ cursor: "copy" }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              const r = stageRef.current?.getBoundingClientRect();
              if (r) postToPreview(dragAtMessage((e.clientX - r.left - tx) / scale, (e.clientY - r.top) / scale));
            }}
            onDrop={(e) => {
              e.preventDefault();
              const r = stageRef.current?.getBoundingClientRect();
              let payload: unknown = drag.payload;
              const raw = e.dataTransfer.getData(DRAG_MIME);
              if (raw) { try { payload = JSON.parse(raw); } catch { /* fall back to broadcast payload */ } }
              if (r) postToPreview(dropAtMessage((e.clientX - r.left - tx) / scale, (e.clientY - r.top) / scale, payload));
              setDrag(null);
            }}
          >
            <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-accent px-3 py-1 text-xs font-medium text-white shadow-panel">
              Drop onto a content area to add the block
            </div>
          </div>
        )}
        {anchor && overlay && (
          <>
            {/* Highlight ring over the element being edited. */}
            <div
              className="pointer-events-none absolute z-10 rounded-xs ring-2 ring-accent"
              style={anchor.ring}
              aria-hidden
            />
            {/* The anchored editor card (unscaled admin UI). */}
            <Surface
              ref={cardRef}
              tabIndex={-1}
              elevation={2}
              radius="lg"
              // flex column + overflow-hidden so the maxHeight actually binds:
              // whatever the card holds gives up its own height and scrolls
              // inside, rather than running off the bottom of the pane.
              className="absolute z-20 flex flex-col overflow-hidden"
              style={{ ...anchor.card, width: CARD_W }}
              role="dialog"
              aria-label={overlay.label ?? "Edit property"}
            >
              {overlay.content}
            </Surface>
          </>
        )}
      </div>
    </div>
  );
}
