import type { BlockSummary, ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { asText } from "./as-text.js";
import { EditorField } from "./EditorField.js";
import { OverlayAi } from "./OverlayAi.js";
import { commitTarget, type FieldTarget, readTarget } from "./overlay-target.js";
import { pageAiContext } from "./page-text.js";
import { SaveIndicator } from "./SaveIndicator.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { OnPageEditing } from "./useOnPageEditing.js";

interface OnPageFieldEditorProps {
  target: FieldTarget;
  blockIndex: number | undefined;
  form: ContentDetail;
  doc: DocumentForm;
  onPage: OnPageEditing;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  canEdit: boolean;
  locale: string;
}

export function OnPageFieldEditor({ target, blockIndex, form, doc, onPage, types, sharedBlocks, canEdit, locale }: OnPageFieldEditorProps) {
  const current = readTarget(target, form);
  const showOnPage = (v: unknown) => {
    if (target.kind === "name") onPage.patchLiveText("name", asText(v));
    else onPage.pushLivePatch(target.def, v, blockIndex);
  };
  const apply = (v: unknown) => {
    commitTarget(target, doc, v);
    showOnPage(v);
  };
  const isCopy = target.kind === "name" || target.def.type === "text" || target.def.type === "markdown";
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold text-fg">Edit on page</span>
        <SaveIndicator state={doc.saveState} />
        <button className="ml-auto rounded p-1 text-muted hover:bg-line hover:text-fg" aria-label="Close" onClick={onPage.closeOpe}>✕</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {target.kind === "name" ? (
          <div>
            <label className="field-label" htmlFor="ope-name">Name</label>
            <input
              id="ope-name"
              aria-label="Name"
              className="field-input"
              value={form.name}
              disabled={!canEdit}
              onChange={(e) => apply(e.target.value)}
            />
          </div>
        ) : (
          <EditorField
            field={target.def}
            value={current}
            disabled={!canEdit}
            types={types}
            sharedBlocks={sharedBlocks}
            onChange={apply}
          />
        )}
        {canEdit && isCopy && (
          <OverlayAi
            current={asText(current)}
            context={pageAiContext(form)}
            locale={locale}
            onApply={apply}
            onPreview={(v) => showOnPage(v ?? asText(readTarget(target, doc.latest() ?? form)))}
          />
        )}
      </div>
    </div>
  );
}
