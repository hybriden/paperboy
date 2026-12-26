import type { BlockInstance, BlockSummary, ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { newBlock } from "../../lib/block-drop.js";
import { pbabParam } from "../../lib/experiments.js";
import { blockPreviewPath, PreviewPane, type PreviewMode } from "../PreviewPane.js";
import type { PreviewOverlay } from "../preview/types.js";
import { useToast } from "../ui/toast.js";
import { AddBlockCard } from "./AddBlockCard.js";
import { insertBlock } from "./block-edits.js";
import { OnPageFieldEditor } from "./OnPageFieldEditor.js";
import { fieldTarget, paletteArea } from "./overlay-target.js";
import { BorrowedPagePicker, PreviewVersionPicker } from "./PreviewTargetPicker.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";
import type { OnPageEditing } from "./useOnPageEditing.js";
import type { PreviewTarget } from "./usePreviewTarget.js";

interface EditorPreviewProps {
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  documentId: string;
  locale: string;
  type: ContentTypeDef | undefined;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  form: ContentDetail;
  doc: DocumentForm;
  canEdit: boolean;
  onPage: OnPageEditing;
  opeMode: PreviewMode;
  blockFrame: boolean;
  externalPreview: boolean;
  previewTarget: PreviewTarget;
  experiments: ExperimentEntry;
}

export function EditorPreview(props: EditorPreviewProps) {
  const { documentId, form, onPage, blockFrame, externalPreview, previewTarget, experiments } = props;
  const { previewPage, borrowedUrlPath } = previewTarget;
  const { forcedArm } = experiments;
  const overlay = usePreviewOverlay(props);
  const blockUrlPath = previewPage ? borrowedUrlPath : blockPreviewPath(documentId);
  return (
    <PreviewPane
      frameRef={props.frameRef}
      locale={props.locale}
      urlPath={blockFrame ? blockUrlPath : form.urlPath}
      documentId={externalPreview && previewPage ? previewPage.documentId : documentId}
      kind={blockFrame ? "page" : form.kind}
      refreshSignal={onPage.previewRefresh}
      focusField={externalPreview ? null : onPage.propFocus}
      mode={externalPreview ? "inspect" : props.opeMode}
      livePatch={externalPreview ? null : onPage.livePatch}
      toolbarExtra={toolbarExtra(props)}
      extraQuery={forcedArm ? pbabParam(forcedArm.id, forcedArm.arm) : ""}
      overlay={overlay}
    />
  );
}

function toolbarExtra({ blockFrame, previewTarget, experiments, onPage }: EditorPreviewProps): React.ReactNode {
  if (blockFrame) return <BorrowedPagePicker previewTarget={previewTarget} closeOverlay={onPage.closeOpe} />;
  if (experiments.pageExperiments.length === 0) return undefined;
  return <PreviewVersionPicker experiments={experiments} closeOverlay={onPage.closeOpe} />;
}

function usePreviewOverlay({ onPage, type, types, form, doc, canEdit, sharedBlocks, locale }: EditorPreviewProps): PreviewOverlay | null {
  const toast = useToast();
  const { ope, closeOpe } = onPage;
  if (!ope || !type) return null;
  const anchor = { rect: ope.rect, ox: ope.ox, oy: ope.oy, n: ope.n, onClose: closeOpe };
  // "＋ Add block" from the preview's area chip: an anchored palette
  // instead of a field editor. Appends EXACTLY as the sidebar
  // ContentArea does (same instance shapes, same allow-list home).
  if (ope.add) {
    const areaDef = paletteArea(ope, type, types, form.data);
    if (!areaDef || !canEdit) return null;
    const append = (block: BlockInstance, label: string | undefined) => {
      insertBlock(doc, { field: areaDef.name, path: ope.path, index: ope.index }, block);
      closeOpe();
      toast.success("Block added", label ? `Added “${label}”.` : "Added to the content area.");
    };
    return {
      ...anchor,
      label: "Add block",
      content: (
        <AddBlockCard
          def={areaDef}
          types={types}
          sharedBlocks={sharedBlocks}
          onAddInline={(blockType, label) => append(newBlock({ blockType, inline: {} }), label)}
          onAddShared={(documentId, blockType, label) => append(newBlock({ blockType, ref: documentId }), label)}
          onClose={closeOpe}
        />
      ),
    };
  }
  const target = fieldTarget(ope, type, types, form.data);
  if (!target) return null;
  return {
    ...anchor,
    content: (
      <OnPageFieldEditor
        target={target}
        blockIndex={ope.block?.index}
        form={form}
        doc={doc}
        onPage={onPage}
        types={types}
        sharedBlocks={sharedBlocks}
        canEdit={canEdit}
        locale={locale}
      />
    ),
  };
}
