import { skipToken, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api } from "../../lib/api.js";

export type PreviewTarget = ReturnType<typeof usePreviewTarget>;

export function usePreviewTarget({ documentId, locale, isBlock }: { documentId: string; locale: string; isBlock: boolean }) {
  const usage = useQuery({
    queryKey: ["references", documentId],
    queryFn: ({ signal }) => api.references(documentId, signal),
    enabled: isBlock,
  });
  const usingPages = useMemo(() => (usage.data ?? []).filter((r) => r.kind === "page"), [usage.data]);
  const [previewPageId, setPreviewPageId] = useState<string | null>(null);
  const previewPage = previewPageId ? usingPages.find((p) => p.documentId === previewPageId) : undefined;
  const borrowedId = previewPage?.documentId;
  const previewPageDetail = useQuery({
    queryKey: ["content", borrowedId ?? "", locale],
    queryFn: borrowedId && isBlock ? ({ signal }) => api.get(borrowedId, locale, signal) : skipToken,
  });
  return { usage: usage.data, usingPages, previewPage, borrowedUrlPath: previewPageDetail.data?.urlPath ?? null, setPreviewPageId };
}
