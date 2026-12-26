import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.js";
import { previewOrigin, previewTokenUsable } from "../../lib/preview-origin.js";
import { isStartPage, publicSiteUrl } from "./preview-url.js";

/**
 * How long before expiry we refresh the preview token. The API mints 15-minute
 * tokens; refreshing at 10 keeps a long editing session from loading a preview with
 * an already-dead token.
 */
const PREVIEW_TOKEN_REFRESH_MS = 10 * 60 * 1000;

interface PreviewSourceInput {
  locale: string;
  urlPath: string | null;
  documentId: string | undefined;
  reload: number;
  extraQuery: string;
}

export function usePreviewSource({ locale, urlPath, documentId, reload, extraQuery }: PreviewSourceInput) {
  // Preview origin is configured in Settings → General; nothing is framed until
  // it is known.
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  // Every post below is addressed to THIS origin, never "*": a wildcard would
  // deliver draft content (patchMessage carries the rendered field html) to
  // whatever the iframe currently holds — and an editor clicking an external link
  // inside the preview is enough to make that a third party. Null = unknown
  // origin, in which case we post nothing rather than broadcasting.
  const targetOrigin = previewOrigin(site.data);
  const isStart = isStartPage(site.data, documentId);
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
  return { src, targetOrigin, isStart, unavailableReason: unavailableReason(site.isSuccess && !targetOrigin, previewToken) };
}

function unavailableReason(noPreviewUrl: boolean, token: { isError: boolean; error: Error | null }): string {
  if (noPreviewUrl) return "No preview URL is set for this site. Add one under Settings → General to preview drafts here.";
  // Show the SERVER's reason, never a guessed one. This used to hardcode
  // "the server has no PREVIEW_SECRET configured", which became a lie the
  // moment the mint route also started returning 403 for section-scoped
  // roles — telling an Author to go fix a config that is perfectly fine.
  // Both messages are written to be read by the person seeing them.
  if (token.isError) return token.error?.message ?? "Preview isn’t available right now.";
  return "Preparing preview…";
}
