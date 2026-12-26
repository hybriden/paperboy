import { versionName } from "../../lib/experiments.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";
import type { PreviewTarget } from "./usePreviewTarget.js";

export function BorrowedPagePicker({ previewTarget, closeOverlay }: { previewTarget: PreviewTarget; closeOverlay: () => void }) {
  const { usingPages, previewPage, setPreviewPageId } = previewTarget;
  if (usingPages.length === 0) return <span className="text-xs text-muted">Standalone</span>;
  return (
    <select
      className="field-input-dense max-w-[200px]"
      aria-label="Preview target"
      value={previewPage?.documentId ?? ""}
      onChange={(e) => {
        closeOverlay(); // a borrowed page has no On-page; drop an open overlay
        setPreviewPageId(e.target.value || null);
      }}
    >
      <option value="">Standalone</option>
      {usingPages.map((p) => (
        <option key={p.documentId} value={p.documentId}>on {p.name}</option>
      ))}
    </select>
  );
}

export function PreviewVersionPicker({ experiments, closeOverlay }: { experiments: ExperimentEntry; closeOverlay: () => void }) {
  const { pageExperiments, forcedArm, setPreviewArm } = experiments;
  return (
    <>
      <select
        className="field-input-dense max-w-[200px]"
        aria-label="Preview version"
        value={forcedArm ? `${forcedArm.id}:${forcedArm.arm}` : ""}
        onChange={(e) => {
          closeOverlay(); // another version has no On-page; drop an open overlay
          const [id, arm] = e.target.value.split(":");
          setPreviewArm(arm ? { id: Number(id), arm } : null);
        }}
      >
        <option value="">Version A (the page)</option>
        {pageExperiments.flatMap((e) =>
          e.arms.filter((a) => a.key !== "a").map((a) => (
            <option key={`${e.id}:${a.key}`} value={`${e.id}:${a.key}`}>
              {pageExperiments.length > 1 ? `${e.name}: ` : ""}{versionName(a.key)}{a.label ? ` · ${a.label}` : ""}
            </option>
          )),
        )}
      </select>
      {forcedArm && <span className="text-xs text-muted">On-page editing is off: edit version {forcedArm.arm.toUpperCase()} in the experiment panel.</span>}
    </>
  );
}
