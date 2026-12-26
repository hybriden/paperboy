import { skipToken, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api } from "../../lib/api.js";

export type PreviewTarget = ReturnType<typeof usePreviewTarget>;

export function usePreviewTarget({ documentId, locale, isBlock }: { documentId: string; locale: string; isBlock: boolean }) {
  // "Used on": the documents referencing this one. Blocks only — pages are
  // reached from the tree, and a global renders everywhere by definition. Same
  // query key as the Used-on dialog, so the two share one fetch. This is what
  // lets a block BORROW a page for its preview (see useEditorView).
  const usage = useQuery({
    queryKey: ["references", documentId],
    queryFn: ({ signal }) => api.references(documentId, signal),
    enabled: isBlock,
  });
  const usingPages = useMemo(() => (usage.data ?? []).filter((r) => r.kind === "page"), [usage.data]);
  // Preview target for a block: null = the STANDALONE block preview (the
  // frontend's /preview/block/{id} contract route); a page id = borrow that
  // page. State resets per document (the editor remounts keyed by documentId).
  const [previewPageId, setPreviewPageId] = useState<string | null>(null);
  const previewPage = previewPageId ? usingPages.find((p) => p.documentId === previewPageId) : undefined;
  // The borrowed page's locale variant carries its urlPath — same cache key as
  // opening that page in the editor, so navigating there afterwards is warm.
  const borrowedId = previewPage?.documentId;
  const previewPageDetail = useQuery({
    queryKey: ["content", borrowedId ?? "", locale],
    queryFn: borrowedId && isBlock ? ({ signal }) => api.get(borrowedId, locale, signal) : skipToken,
  });
  return { usage: usage.data, usingPages, previewPage, borrowedUrlPath: previewPageDetail.data?.urlPath ?? null, setPreviewPageId };
}
