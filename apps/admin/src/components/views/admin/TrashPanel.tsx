import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* --------------------------------- Trash ---------------------------------- */
export function TrashPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const trash = useQuery({ queryKey: ["trash"], queryFn: ({ signal }) => api.listTrash(signal) });
  const restore = useMutation({
    mutationFn: (id: string) => api.restoreContent(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["trash"] });
      void qc.invalidateQueries({ queryKey: ["tree", "root"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Restored", "Re-publish to make it live again.");
    },
    onError: (e) => toast.error("Couldn’t restore", (e).message),
  });
  const empty = useMutation({
    mutationFn: () => api.emptyTrash(),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["trash"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Trash emptied", `Permanently deleted ${r.purged} item${r.purged === 1 ? "" : "s"}.`);
    },
    onError: (e) => toast.error("Couldn’t empty trash", (e).message),
  });
  const count = trash.data?.length ?? 0;
  return (
    <PanelShell
      hint="Deleted content is unpublished and recoverable here."
      action={
        count > 0 ? (
          <button
            className="rounded px-2 py-1 text-xs text-danger hover:bg-danger/10 disabled:opacity-50"
            disabled={empty.isPending}
            onClick={() => { if (confirm(`Permanently delete all ${count} item${count === 1 ? "" : "s"} in the trash? This cannot be undone.`)) empty.mutate(); }}
          >
            <Icon.Trash width={13} height={13} /> Empty trash
          </button>
        ) : undefined
      }
    >
      {(trash.data ?? []).map((t) => (
        <div key={t.documentId} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <Icon.Trash width={15} height={15} className="text-muted" />
          <span className="font-medium text-fg">{t.name}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{t.type}</code>
          <span className="text-[11px] text-muted">deleted {new Date(t.deletedAt).toLocaleString()}</span>
          <button className="ml-auto btn-subtle px-2 py-0.5 text-xs" onClick={() => restore.mutate(t.documentId)}>
            <Icon.History width={13} height={13} /> Restore
          </button>
        </div>
      ))}
      {trash.data?.length === 0 && <p className="p-4 text-sm text-muted">Trash is empty.</p>}
    </PanelShell>
  );
}
