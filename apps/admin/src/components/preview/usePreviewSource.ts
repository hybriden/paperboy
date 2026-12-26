import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.js";
import { previewOrigin, previewTokenUsable } from "../../lib/preview-origin.js";
import { isStartPage, publicSiteUrl } from "./preview-url.js";

const PREVIEW_TOKEN_REFRESH_MS = 10 * 60 * 1000;

interface PreviewSourceInput {
  locale: string;
  urlPath: string | null;
  documentId: string | undefined;
  reload: number;
  extraQuery: string;
}

export function usePreviewSource({ locale, urlPath, documentId, reload, extraQuery }: PreviewSourceInput) {
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  // Why: Posting to "*" would hand draft content to whatever site the iframe has navigated to.
  const targetOrigin = previewOrigin(site.data);
  const isStart = isStartPage(site.data, documentId);
  // Why: An expired token makes the frontend render published content without the bridge, which reads as a frontend with no bridge.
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
  const usableToken = previewTokenUsable(previewToken.data?.expiresAt) ? previewToken.data : undefined;
  const lastMintRef = useRef(0);
  useEffect(() => {
    if (!previewToken.data || usableToken) return;
    // Why: With clock skew the token still reads as dead and the deps stop changing, so an early return would strand the pane.
    const wait = Math.max(0, 5000 - (Date.now() - lastMintRef.current));
    const t = setTimeout(() => {
      lastMintRef.current = Date.now();
      void previewToken.refetch();
    }, wait);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewToken.data, usableToken]);
  // Why: A fresh token changes src and reloads the whole page, so the framed one is kept while it is usable.
  const [framedToken, setFramedToken] = useState(usableToken);
  if (framedToken !== usableToken && !previewTokenUsable(framedToken?.expiresAt)) setFramedToken(usableToken);
  const src = framedToken && targetOrigin
    ? `${publicSiteUrl(site.data, locale, urlPath, documentId)}?pbt=${encodeURIComponent(framedToken.token)}${framedToken.site ? `&pbs=${encodeURIComponent(framedToken.site)}` : ""}&n=${reload}${extraQuery}`
    : null;
  return { src, targetOrigin, isStart, unavailableReason: unavailableReason(site.isSuccess && !targetOrigin, previewToken) };
}

function unavailableReason(noPreviewUrl: boolean, token: { isError: boolean; error: Error | null }): string {
  if (noPreviewUrl) return "No preview URL is set for this site. Add one under Settings → General to preview drafts here.";
  if (token.isError) return token.error?.message ?? "Preview isn’t available right now.";
  return "Preparing preview…";
}
