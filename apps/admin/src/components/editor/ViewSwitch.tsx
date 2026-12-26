import type { EditorView, EditorViewState } from "./useEditorView.js";

const VIEWS: readonly (readonly [view: EditorView, label: string, title: string])[] = [
  ["props", "Properties", "All-properties form"],
  ["split", "Side by side", "Form + live preview"],
  ["onpage", "On-page", "Edit directly on the page"],
];

export function ViewSwitch({ editorView, borrowsPage }: { editorView: EditorViewState; borrowsPage: boolean }) {
  const { view, setView, previewable, blockPreview } = editorView;
  return (
    <div className="flex rounded-(--radius) bg-line/70 p-0.5" role="group" aria-label="Editor view">
      {VIEWS.map(([v, label, title]) => {
        const enabled = previewable || v === "props" || (blockPreview && (v === "split" || !borrowsPage));
        const disabledTitle = blockPreview
          ? "On-page editing works on the standalone preview — pick “Standalone” as the preview target."
          : "A global renders across the site. Editing happens right here.";
        const enabledTitle =
          v === "split" && !previewable ? "Preview this block on its own, or on a page that uses it" : title;
        return (
          <button
            key={v}
            className={`rounded-[calc(var(--radius)-2px)] px-2.5 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${
              view === v ? "bg-panel font-medium text-fg shadow-panel" : "text-muted hover:text-fg"
            }`}
            aria-pressed={view === v}
            disabled={!enabled}
            title={enabled ? enabledTitle : disabledTitle}
            onClick={() => setView(v)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
