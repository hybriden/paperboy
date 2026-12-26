import { Icon } from "../../lib/icons.js";
import { isStandaloneUrl } from "./preview-url.js";

export function BridgeHint({
  targetOrigin,
  urlPath,
  hintDismissed,
  dismissHint,
}: {
  targetOrigin: string;
  urlPath: string | null;
  hintDismissed: boolean;
  dismissHint: () => void;
}) {
  const standalone = isStandaloneUrl(urlPath);
  if (hintDismissed) {
    // The standalone paragraph escapes the dismissal: dismissing was a
    // verdict on "my frontend has no bridge, fine" — a missing contract
    // ROUTE is a different failure, and hiding its diagnosis leaves an
    // unexplained empty frame.
    if (!standalone) return null;
    return (
      <div className="pointer-events-auto absolute inset-x-0 bottom-0 border-t border-line bg-panel/95 p-3 text-xs text-muted">
        <strong className="text-fg">This is a standalone block preview</strong> — it needs the frontend contract
        route <code className="font-mono">/{"{locale}"}/preview/block/{"{documentId}"}</code> (see{" "}
        <code className="font-mono">apps/web</code> for the reference implementation). Until the frontend adds
        it, pick a page that uses this block from the toolbar’s preview target instead.
      </div>
    );
  }
  return (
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
      {standalone && (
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
  );
}
