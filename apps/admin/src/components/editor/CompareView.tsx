import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ContentTypeDef } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { diffFields, wordDiff } from "../../lib/version-diff.js";

/** Field-by-field diff of two versions. Text-like fields get an inline word-diff. */
export function CompareView({
  documentId,
  locale,
  type,
  aId,
  bId,
  onBack,
}: {
  documentId: string;
  locale: string;
  type: ContentTypeDef | undefined;
  aId: number;
  bId: number;
  onBack: () => void;
}) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const a = useQuery({ queryKey: ["version", documentId, locale, aId], queryFn: ({ signal }) => api.version(documentId, locale, aId, signal) });
  const b = useQuery({ queryKey: ["version", documentId, locale, bId], queryFn: ({ signal }) => api.version(documentId, locale, bId, signal) });

  if (a.isLoading || b.isLoading || !a.data || !b.data) {
    return <p className="py-6 text-center text-sm text-muted">Loading versions…</p>;
  }
  const fields = diffFields(type, a.data, b.data);
  const changed = fields.filter((f) => f.changed);
  const shown = showUnchanged ? fields : changed;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <button className="btn-subtle px-2 py-1 text-xs" onClick={onBack}>← Back to list</button>
        <span className="text-muted">
          <span className="font-mono text-danger">A v{a.data.versionNumber}</span> →{" "}
          <span className="font-mono text-published">B v{b.data.versionNumber}</span> · {changed.length} changed field{changed.length === 1 ? "" : "s"}
        </span>
        <label className="flex items-center gap-1.5 text-muted">
          <input type="checkbox" aria-label="Show unchanged" checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)} /> Show unchanged
        </label>
      </div>
      {shown.length === 0 && <p className="py-6 text-center text-sm text-muted">No differences between these versions.</p>}
      <div className="max-h-[60vh] space-y-3 overflow-auto pr-1">
        {shown.map((f) => (
          <div key={f.key} className={`rounded border px-3 py-2 ${f.changed ? "border-line" : "border-line/50 opacity-70"}`}>
            <div className="mb-1 flex items-center gap-2 group-label">
              {f.label}
              {!f.changed && <span className="rounded bg-line px-1 text-[10px] normal-case text-muted">unchanged</span>}
            </div>
            {f.changed ? (
              <ChangedText aText={f.aText} bText={f.bText} />
            ) : (
              <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted">{f.bText || <span className="italic">empty</span>}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Inline word diff, or plain before/after when the field is too long to diff in the tab. */
function ChangedText({ aText, bText }: { aText: string; bText: string }) {
  const diff = wordDiff(aText, bText);
  if (!diff) {
    return (
      <div className="space-y-1 text-sm leading-relaxed">
        <p className="text-xs text-muted">Too long to compare word by word — before, then after:</p>
        <del className="block whitespace-pre-wrap wrap-break-word bg-danger/10 px-1 text-danger no-underline">{aText}</del>
        <ins className="block whitespace-pre-wrap wrap-break-word bg-published/10 px-1 text-published no-underline">{bText}</ins>
      </div>
    );
  }
  return (
    <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-fg">
      {diff.map((s, i) => {
        if (s.t === "eq") return <span key={i}>{s.s}</span>;
        if (s.t === "del") return <del key={i} className="bg-danger/15 text-danger line-through decoration-1">{s.s}</del>;
        return <ins key={i} className="bg-published/15 text-published no-underline">{s.s}</ins>;
      })}
      {aText === "" && bText === "" && <span className="text-muted">(structural change)</span>}
    </p>
  );
}
