import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api.js";
import { Icon } from "../../lib/icons.js";
import { Badge } from "../ui/badge.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { EmptyState } from "../ui/empty-state.js";
import { Skeleton } from "../ui/skeleton.js";

export function ReferencesDialog({
  documentId,
  open,
  onOpenChange,
  onNavigate,
}: {
  documentId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onNavigate: (id: string) => void;
}) {
  const refs = useQuery({
    queryKey: ["references", documentId],
    queryFn: ({ signal }) => api.references(documentId, signal),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Used on" description="Documents that reference this one — via a reference field or a shared block." size="md">
        {refs.isLoading && (
          <div className="space-y-1">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}
          </div>
        )}
        {refs.data?.length === 0 && <EmptyState>Nothing references this yet — it's safe to change or delete.</EmptyState>}
        {refs.data && refs.data.length > 0 && (
          <ul className="max-h-[60vh] divide-y divide-line overflow-auto">
            {refs.data.map((r) => (
              <li key={r.documentId}>
                <button className="flex w-full items-center gap-2 px-1 py-2.5 text-left text-sm hover:bg-canvas" onClick={() => onNavigate(r.documentId)}>
                  {r.kind === "block" ? <Icon.Block width={16} height={16} className="shrink-0 text-muted" /> : <Icon.File width={16} height={16} className="shrink-0 text-muted" />}
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{r.name}</span>
                  <span className="shrink-0 text-xs text-muted">via {r.fields.join(", ")}</span>
                  <Badge tone={r.kind === "block" ? "default" : "primary"}>{r.kind}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
