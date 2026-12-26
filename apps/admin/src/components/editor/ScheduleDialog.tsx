import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ContentDetail } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { useToast } from "../ui/toast.js";

/** ISO (UTC) ↔ datetime-local input value (local time) conversions. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string): string | null {
  if (!v) return null;
  return new Date(v).toISOString(); // browser parses datetime-local as local time
}

function scheduledToast(updated: ContentDetail): [title: string, description: string] {
  if (updated.publishAt) return ["Publish scheduled", `Goes live ${new Date(updated.publishAt).toLocaleString()}.`];
  const title = updated.status === "published" ? "Published" : "Schedule updated";
  return [title, updated.expireAt ? `Expires ${new Date(updated.expireAt).toLocaleString()}.` : "Schedule cleared."];
}

export function ScheduleDialog({
  documentId,
  locale,
  publishAt,
  expireAt,
  open,
  onOpenChange,
  onDone,
}: {
  documentId: string;
  locale: string;
  publishAt: string | null;
  expireAt: string | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: (updated: ContentDetail) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [pub, setPub] = useState(() => toLocalInput(publishAt));
  const [exp, setExp] = useState(() => toLocalInput(expireAt));

  const save = useMutation({
    mutationFn: (body: { publishAt: string | null; expireAt: string | null }) => api.schedule(documentId, locale, body),
    onSuccess: (updated) => {
      void qc.invalidateQueries({ queryKey: ["dashboard"] }); // scheduling changes the dashboard's scheduled count
      toast.success(...scheduledToast(updated));
      onDone(updated);
      onOpenChange(false);
    },
    onError: (e) => toast.error("Couldn’t update schedule", (e).message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Schedule publish" description={`Timed go-live and expiry for ${locale.toUpperCase()}.`} size="md">
        <div className="space-y-4">
          <div>
            <label className="field-label" htmlFor="sched-pub">Publish at</label>
            <input id="sched-pub" aria-label="Publish at" type="datetime-local" className="field-input" value={pub} onChange={(e) => setPub(e.target.value)} />
            <p className="mt-1 text-xs text-muted">A future time schedules the current draft to go live automatically. Empty/past publishes now.</p>
          </div>
          <div>
            <label className="field-label" htmlFor="sched-exp">Expire (unpublish) at</label>
            <input id="sched-exp" aria-label="Expire at" type="datetime-local" className="field-input" value={exp} onChange={(e) => setExp(e.target.value)} />
            <p className="mt-1 text-xs text-muted">After this time the content is removed from the public delivery API.</p>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              className="btn-subtle text-xs"
              disabled={save.isPending || (!publishAt && !expireAt && !pub && !exp)}
              onClick={() => save.mutate({ publishAt: null, expireAt: null })}
            >
              Clear schedule
            </button>
            <div className="flex gap-2">
              <button className="btn-subtle" onClick={() => onOpenChange(false)}>Cancel</button>
              <button
                className="btn-primary"
                disabled={save.isPending}
                onClick={() => save.mutate({ publishAt: fromLocalInput(pub), expireAt: fromLocalInput(exp) })}
              >
                {save.isPending ? "Saving…" : "Save schedule"}
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
