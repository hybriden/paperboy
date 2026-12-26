import { useMutation } from "@tanstack/react-query";
import type { ContentTypeDef } from "@paperboy/shared";
import { api, type AiTask } from "../../lib/api.js";
import { AI_OFF_HINT } from "../../lib/useAiStatus.js";
import { useToast } from "../ui/toast.js";
import { pageText } from "./page-text.js";
import type { DocumentForm } from "./useDocumentForm.js";

export type WritingAssistant = ReturnType<typeof useWritingAssistant>;

// ----- AI editorial assistant (SEO meta generation from the page content) -----
export function useWritingAssistant({ type, doc, canEdit }: { type: ContentTypeDef | undefined; doc: DocumentForm; canEdit: boolean }) {
  const toast = useToast();
  const hasField = (name: string) => Boolean(type?.fields.some((f) => f.name === name));
  const hasTitle = hasField("metaTitle");
  const hasDescription = hasField("metaDescription");
  const ai = useMutation({
    mutationFn: (v: { task: AiTask; field: string }) => api.aiAssist(v.task, pageText(type, doc.latest())).then((r) => ({ ...r, field: v.field })),
    onSuccess: (r) => {
      doc.setField(r.field, r.result);
      if (r.provider === "fallback") toast.success("Draft suggestion added", AI_OFF_HINT);
      else toast.success("Suggestion applied");
    },
    onError: (e) => toast.error("Writing assistant failed", (e).message),
  });
  async function aiSeoBoth() {
    if (hasTitle) await ai.mutateAsync({ task: "meta_title", field: "metaTitle" });
    if (hasDescription) await ai.mutateAsync({ task: "meta_description", field: "metaDescription" });
  }
  return {
    hasTitle,
    hasDescription,
    available: canEdit && (hasTitle || hasDescription),
    isPending: ai.isPending,
    suggestTitle: () => ai.mutate({ task: "meta_title", field: "metaTitle" }),
    suggestDescription: () => ai.mutate({ task: "meta_description", field: "metaDescription" }),
    suggestBoth: () => void aiSeoBoth(),
  };
}
