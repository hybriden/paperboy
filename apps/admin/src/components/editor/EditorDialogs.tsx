import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { BlockSummary, ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { BuildFromBriefDialog } from "../BuildFromBrief.js";
import { ExperimentPanel } from "../ExperimentPanel.js";
import { blocksOf } from "../../lib/block-path.js";
import { ReferencesDialog } from "./ReferencesDialog.js";
import { ScheduleDialog } from "./ScheduleDialog.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { EditorDialogState } from "./useEditorDialogs.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";
import { VersionsDialog } from "./VersionsDialog.js";

interface EditorDialogsProps {
  documentId: string;
  locale: string;
  type: ContentTypeDef | undefined;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  form: ContentDetail;
  doc: DocumentForm;
  canEdit: boolean;
  dialogs: EditorDialogState;
  experiments: ExperimentEntry;
}

export function EditorDialogs({ documentId, locale, type, types, sharedBlocks, form, doc, canEdit, dialogs, experiments }: EditorDialogsProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { experimentPanel, setExperimentPanel } = experiments;
  const isPage = form.kind === "page";
  const experimentArea = experimentPanel ? type?.fields.find((f) => f.name === experimentPanel.area && f.type === "contentArea") : undefined;
  return (
    <>
      {dialogs.showVersions && (
        <VersionsDialog
          documentId={documentId}
          locale={locale}
          type={type}
          canRestore={canEdit}
          mode={dialogs.versionsMode}
          open={dialogs.showVersions}
          onOpenChange={dialogs.setShowVersions}
          onRestored={(updated) => {
            doc.replaceForm(updated);
            doc.dropPendingEdits();
            doc.markLoaded();
            doc.setSaveState("idle");
            qc.setQueryData(["content", documentId, locale], updated);
            void qc.invalidateQueries({ queryKey: ["tree"] });
          }}
        />
      )}

      {dialogs.showReferences && (
        <ReferencesDialog
          documentId={documentId}
          open={dialogs.showReferences}
          onOpenChange={dialogs.setShowReferences}
          onNavigate={(id) => {
            dialogs.setShowReferences(false);
            void navigate(`/edit/${id}`);
          }}
        />
      )}

      {dialogs.showBrief && (
        <BuildFromBriefDialog
          parentId={isPage ? documentId : null}
          parentName={isPage ? form.name : null}
          locale={locale}
          open={dialogs.showBrief}
          onOpenChange={dialogs.setShowBrief}
        />
      )}

      {experimentPanel && experimentArea && (
        <ExperimentPanel
          id={experimentPanel.id}
          documentId={documentId}
          locale={locale}
          area={experimentArea}
          areaBlocks={blocksOf(form.data[experimentArea.name])}
          types={types}
          sharedBlocks={sharedBlocks}
          onOpen={(id) => setExperimentPanel({ id, area: experimentArea.name })}
          onClose={() => setExperimentPanel(null)}
          // Like publish: the pending edits land first, so the winner merges
          // over them instead of the autosave being refused afterwards.
          beforeEnd={doc.saveNow}
          onEnded={() => {
            // Ending with a winner may have rewritten the area's draft: re-seed the form.
            doc.reseedFromServer();
          }}
        />
      )}

      {dialogs.showSchedule && (
        <ScheduleDialog
          documentId={documentId}
          locale={locale}
          publishAt={form.publishAt}
          expireAt={form.expireAt}
          open={dialogs.showSchedule}
          onOpenChange={dialogs.setShowSchedule}
          onDone={(updated) => {
            doc.replaceForm(updated);
            doc.dropPendingEdits();
            doc.setSaveState("idle");
            qc.setQueryData(["content", documentId, locale], updated);
            void qc.invalidateQueries({ queryKey: ["tree"] });
            void qc.invalidateQueries({ queryKey: ["versions", documentId, locale] });
          }}
        />
      )}
    </>
  );
}
