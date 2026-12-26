import type { BlockSummary, ContentDetail, ContentTypeDef, FieldDef, SessionUser } from "@paperboy/shared";
import type { BlockPath } from "../../lib/block-path.js";
import { filterFields } from "../../lib/field-filter.js";
import { fieldWidthClass } from "../../lib/field-width.js";
import { FormSubmissions } from "../FormSubmissions.js";
import { EditorField } from "./EditorField.js";
import { ExperimentAreaAction } from "./ExperimentAreaAction.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";
import { SUBMISSIONS_TAB, type usePropertyTabs } from "./usePropertyTabs.js";

interface PropertyFormProps {
  documentId: string;
  user: SessionUser;
  type: ContentTypeDef | undefined;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  form: ContentDetail;
  doc: DocumentForm;
  canEdit: boolean;
  tabs: ReturnType<typeof usePropertyTabs>;
  fieldQuery: string;
  setFieldQuery: (q: string) => void;
  blockPath: BlockPath;
  setBlockPath: (next: BlockPath) => void;
  onActivate: (e: React.FocusEvent | React.MouseEvent) => void;
  locale: string;
  experiments: ExperimentEntry;
}

export function PropertyForm({ documentId, user, type, types, sharedBlocks, form, doc, canEdit, tabs, fieldQuery, setFieldQuery, blockPath, setBlockPath, onActivate, locale, experiments }: PropertyFormProps) {
  const { tab } = tabs;
  const filtered = filterFields(type?.fields ?? [], fieldQuery);
  const matchCount = filtered.reduce((n, g) => n + g.fields.length, 0);
  const groupFields = (type?.fields ?? []).filter((f) => f.group === tab);

  const renderField = (f: FieldDef) => (
    <div key={f.name} data-pb-prop={f.name} className={fieldWidthClass(f)}>
      <EditorField
        field={f}
        value={form.data[f.name]}
        disabled={!canEdit}
        types={types}
        sharedBlocks={sharedBlocks}
        onChange={(v) => doc.setField(f.name, v)}
        error={doc.fieldErrors[f.name]}
        openPath={blockPath}
        onOpenPath={setBlockPath}
        areaAction={form.kind === "page" && f.type === "contentArea" ? <ExperimentAreaAction field={f} locale={locale} experiments={experiments} canEdit={canEdit} /> : undefined}
      />
    </div>
  );

  const fieldList = () => {
    if (filtered.length > 0) {
      return filtered.map((g) => (
        <section key={g.group} className="space-y-5">
          <p className="border-b border-line pb-1.5 group-label">
            {g.group}
          </p>
          {g.fields.map(renderField)}
        </section>
      ));
    }
    if (fieldQuery.trim()) {
      return (
        <p className="text-sm text-muted">
          No property matches “{fieldQuery.trim()}”.{" "}
          <button type="button" className="underline" onClick={() => setFieldQuery("")}>
            Clear the filter
          </button>
        </p>
      );
    }
    return (
      <>
        {groupFields.map(renderField)}
        {type && groupFields.length === 0 && (
          <p className="text-sm text-muted">No properties in this group.</p>
        )}
      </>
    );
  };

  return (
    <section className="h-full overflow-auto">
      <div className="overflow-x-auto border-b border-line bg-panel">
      <div className="mx-auto flex max-w-3xl gap-1 px-1 sm:px-3" role="tablist" aria-label="Property groups">
        {tabs.groups.map((g) => (
          <button key={g} role="tab" aria-selected={tab === g}
            className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium ${tab === g ? "border-accent text-accent-700" : "border-transparent text-muted hover:text-ink"}`}
            onClick={() => tabs.setTab(g)}>
            {g}
          </button>
        ))}
      </div>
      </div>

      {tab !== SUBMISSIONS_TAB && (type?.fields.length ?? 0) > 6 && (
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 pt-4 sm:px-6">
          <input
            className="field-input-dense max-w-[18rem]"
            type="search"
            aria-label="Filter properties"
            placeholder="Filter properties…"
            value={fieldQuery}
            onChange={(e) => setFieldQuery(e.target.value)}
          />
          {fieldQuery.trim() && (
            <span className="text-xs text-muted">
              {matchCount === 0
                ? "no property matches"
                : `${matchCount} propert${matchCount === 1 ? "y" : "ies"}, all groups`}
            </span>
          )}
        </div>
      )}

      {tab === SUBMISSIONS_TAB ? (
        <div className="mx-auto max-w-3xl p-4 sm:p-6">
          <FormSubmissions key={documentId} formId={documentId} canManage={user.permissions.includes("submission.manage")} />
        </div>
      ) : (
        <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6" onFocusCapture={onActivate} onClickCapture={onActivate}>
          {fieldList()}
        </div>
      )}
    </section>
  );
}
