import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { Icon } from "../../lib/icons.js";
import { Badge } from "../ui/badge.js";
import { useConfirm } from "../ui/confirm.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { useToast } from "../ui/toast.js";
import { CompareView } from "./CompareView.js";

export type VersionsMode = "history" | "review";
type VersionSummary = Awaited<ReturnType<typeof api.versions>>[number];

function versionsHeading(comparing: boolean, mode: VersionsMode, localeLabel: string): { title: string; description: string } {
  if (!comparing) return { title: "Version history", description: `All saved versions for this content in ${localeLabel}.` };
  if (mode === "review") return { title: "Review changes", description: `What's about to be published in ${localeLabel} (published → draft).` };
  return { title: "Compare versions", description: `Differences in ${localeLabel}.` };
}

function versionTone(v: VersionSummary): "positive" | "caution" | "default" {
  if (v.isCurrentPublished) return "positive";
  return v.status === "draft" ? "caution" : "default";
}

export function VersionsDialog({
  documentId,
  locale,
  type,
  canRestore,
  mode,
  open,
  onOpenChange,
  onRestored,
}: {
  documentId: string;
  locale: string;
  type: ContentTypeDef | undefined;
  canRestore: boolean;
  mode: VersionsMode;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onRestored: (updated: ContentDetail) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const versions = useQuery({
    queryKey: ["versions", documentId, locale],
    queryFn: ({ signal }) => api.versions(documentId, locale, signal),
  });
  const restore = useMutation({
    mutationFn: (versionId: number) => api.restoreVersion(documentId, locale, versionId),
    onSuccess: (updated) => {
      toast.success("Version restored", "It replaced your working draft — review and publish.");
      onRestored(updated);
      onOpenChange(false);
    },
    onError: (e) => toast.error("Couldn’t restore", (e).message),
  });
  const rows = useMemo(() => versions.data ?? [], [versions.data]);

  // A↔B selection for the compare view. Default to the two most recent versions
  // (rows are sorted newest-first): A = older of the two, B = newest.
  const [selA, setSelA] = useState<number | null>(null);
  const [selB, setSelB] = useState<number | null>(null);
  const [comparing, setComparing] = useState(false);
  // Seeded during render rather than in an effect, which painted one frame with
  // nothing selected. The guard is self-terminating: the first pass sets both
  // ends, so the immediate re-render falls straight through it.
  const [newest, previous] = rows;
  if (newest && previous && selA == null && selB == null) {
    // Review mode jumps straight to the published → draft diff (the pre-publish
    // "what am I about to ship?"). Falls back to the two newest if there's no
    // clean published/draft pair.
    const published = mode === "review" ? rows.find((r) => r.isCurrentPublished) : undefined;
    const draft = mode === "review" ? rows.find((r) => r.status === "draft") : undefined;
    if (published && draft && published.id !== draft.id) {
      setSelA(published.id);
      setSelB(draft.id);
      setComparing(true);
    } else {
      setSelB(newest.id);
      setSelA(previous.id);
    }
  }
  const canCompare = selA != null && selB != null && selA !== selB;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        {...versionsHeading(comparing, mode, locale.toUpperCase())}
        size="xl"
      >
        {comparing && canCompare ? (
          <CompareView
            documentId={documentId}
            locale={locale}
            type={type}
            aId={selA}
            bId={selB}
            onBack={() => setComparing(false)}
          />
        ) : (
          <>
            {versions.isLoading && <p className="py-6 text-center text-sm text-muted">Loading…</p>}
            {!versions.isLoading && rows.length === 0 && <p className="py-6 text-center text-sm text-muted">No versions yet.</p>}
            {rows.length >= 2 && (
              <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span>Pick two versions (A = older, B = newer) to compare.</span>
                <button className="btn-primary px-2.5 py-1 text-xs" disabled={!canCompare} onClick={() => setComparing(true)}>
                  <Icon.History width={13} height={13} /> Compare A ↔ B
                </button>
              </div>
            )}
            <ul className="max-h-[60vh] space-y-1 overflow-auto">
              {rows.map((v) => (
                <VersionRow
                  key={v.id}
                  version={v}
                  comparable={rows.length >= 2}
                  isA={selA === v.id}
                  isB={selB === v.id}
                  onSelectA={() => setSelA(v.id)}
                  onSelectB={() => setSelB(v.id)}
                  canRestore={canRestore}
                  restoring={restore.isPending}
                  onRestore={() =>
                    confirm.ask({
                      title: `Restore version ${v.versionNumber}?`,
                      description:
                        "This replaces your current unpublished draft with that version's content. Your draft is not kept anywhere — this cannot be undone.",
                      confirmLabel: `Restore v${v.versionNumber}`,
                      onConfirm: () => restore.mutate(v.id),
                    })
                  }
                />
              ))}
            </ul>
          </>
        )}
      </DialogContent>
      {confirm.dialog}
    </Dialog>
  );
}

function VersionRow({
  version: v,
  comparable,
  isA,
  isB,
  onSelectA,
  onSelectB,
  canRestore,
  restoring,
  onRestore,
}: {
  version: VersionSummary;
  comparable: boolean;
  isA: boolean;
  isB: boolean;
  onSelectA: () => void;
  onSelectB: () => void;
  canRestore: boolean;
  restoring: boolean;
  onRestore: () => void;
}) {
  return (
    <li className="flex items-center gap-3 rounded border border-line px-3 py-2 text-sm">
      {comparable && (
        <span className="flex items-center gap-1.5" aria-label={`Select version ${v.versionNumber} for comparison`}>
          <label className="flex items-center gap-0.5 text-[10px] font-semibold text-muted">
            <input type="radio" name="cmp-a" aria-label="Select as version A" checked={isA} onChange={onSelectA} disabled={isB} /> A
          </label>
          <label className="flex items-center gap-0.5 text-[10px] font-semibold text-muted">
            <input type="radio" name="cmp-b" aria-label="Select as version B" checked={isB} onChange={onSelectB} disabled={isA} /> B
          </label>
        </span>
      )}
      <span className="font-mono text-xs text-muted">v{v.versionNumber}</span>
      <span className="font-medium text-fg">{v.name}</span>
      <Badge tone={versionTone(v)}>
        {v.isCurrentPublished ? "live" : v.status}
      </Badge>
      {(v.createdVia === "mcp" || v.createdVia === "agent") && (
        <Badge tone="default" title="Written by an agent via MCP">
          <span aria-hidden>🤖</span> agent
        </Badge>
      )}
      <span className="ml-auto text-xs text-muted">{new Date(v.createdAt).toLocaleString()}</span>
      {canRestore && !v.isCurrentPublished && (
        <button
          className="btn-subtle px-2 py-0.5 text-xs"
          disabled={restoring}
          // Restore OVERWRITES the working draft in place (restoreVersion
          // UPDATEs the draft row; it does not append a version), so an
          // editor peeking at an old version could silently destroy hours
          // of unpublished work. The toast used to say it merely "Loaded
          // into a draft", which made it read as harmless.
          onClick={onRestore}
        >
          <Icon.History width={13} height={13} /> Restore
        </button>
      )}
    </li>
  );
}
