import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api.js";
import { editPath } from "../../lib/edit-path.js";
import { useToast } from "../ui/toast.js";
import type { DocumentForm } from "./useDocumentForm.js";

export type DocumentActions = ReturnType<typeof useDocumentActions>;

export function useDocumentActions({ documentId, locale, doc }: { documentId: string; locale: string; doc: DocumentForm }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const publish = useMutation({
    mutationFn: async () => {
      // A save that failed (409, validation, network) must not be followed by a
      // publish of the older server draft: save first, publish only if it lands.
      if (!(await doc.saveNow())) throw new Error("Your latest changes could not be saved, so nothing was published.");
      return api.publish(documentId, locale);
    },
    onSuccess: (updated) => {
      doc.replaceForm(updated);
      doc.setSaveState("idle");
      qc.setQueryData(["content", documentId, locale], updated);
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] }); // publish changes WIP/scheduled/review counts
      // Content areas badge a teaser whose target page is unpublished — publishing
      // THIS page clears that badge wherever it is placed.
      void qc.invalidateQueries({ queryKey: ["pages"] });
      doc.setFieldErrors({});
      toast.success("Published", `“${updated.name}” is live in ${locale.toUpperCase()}.`);
    },
    onError: (e) => {
      const inline = doc.applyFieldErrors(e);
      toast.error("Publish failed", inline ? "Some fields need attention — see the highlighted fields." : (e).message);
    },
  });

  const unpublish = useMutation({
    mutationFn: () => api.unpublish(documentId, locale),
    onSuccess: (updated) => {
      doc.replaceForm(updated);
      qc.setQueryData(["content", documentId, locale], updated);
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] }); // unpublish changes WIP/published counts
      void qc.invalidateQueries({ queryKey: ["pages"] }); // …and re-badges every teaser pointing here
      toast.success("Unpublished", `Removed from the public delivery API.`);
    },
    onError: (e) => toast.error("Couldn’t unpublish", (e).message),
  });

  const discard = useMutation({
    mutationFn: async () => {
      doc.cancelAutosave();
      await api.discardDraft(documentId, locale);
    },
    onSuccess: () => {
      doc.reseedFromServer(); // force re-init from server
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Draft discarded");
    },
    onError: (e) => toast.error("Couldn’t discard draft", (e).message),
  });

  const duplicate = useMutation({
    mutationFn: () => api.duplicate(documentId, locale),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      toast.success("Duplicated", `Created “${created.name}”.`);
      void navigate(editPath(created.documentId, locale));
    },
    onError: (e) => toast.error("Couldn’t duplicate", (e).message),
  });

  // Human approval of an agent-written draft (clears the needs-review flag).
  const approve = useMutation({
    mutationFn: () => api.approveReview(documentId, locale),
    onSuccess: (updated) => {
      doc.mergeMeta({ needsReview: updated.needsReview, updatedVia: updated.updatedVia });
      qc.setQueryData(["content", documentId, locale], updated);
      void qc.invalidateQueries({ queryKey: ["dashboard"] }); // approval clears needs-review → dashboard review count
      toast.success("Draft approved", "The agent-written draft is marked as reviewed.");
    },
    onError: (e) => toast.error("Couldn’t approve", (e).message),
  });

  const trash = useMutation({
    mutationFn: () => api.trash(documentId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Moved to trash", "Restore it from Trash in the side bar.");
      void navigate("/edit");
    },
    onError: (e) => toast.error("Couldn’t delete", (e).message),
  });

  return { publish, unpublish, discard, duplicate, approve, trash };
}
