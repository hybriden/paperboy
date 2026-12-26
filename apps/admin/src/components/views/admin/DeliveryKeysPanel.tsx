import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { oneOf } from "../../../lib/narrow.js";
import { Badge } from "../../ui/badge.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* ----------------------------- Delivery keys ------------------------------ */
const KEY_TYPES = ["public", "preview"] as const;

export function DeliveryKeysPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const keys = useQuery({ queryKey: ["delivery-keys"], queryFn: ({ signal }) => api.deliveryKeys(signal) });
  const [created, setCreated] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof KEY_TYPES)[number]>("public");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const editKeyRef = useRef<HTMLInputElement>(null);
  const editingId = editing?.id;
  useEffect(() => { if (editingId != null) editKeyRef.current?.focus(); }, [editingId]);

  const create = useMutation({
    mutationFn: () => api.createDeliveryKey(name || `${type} key`, type),
    onSuccess: (r) => { setCreated(r.key); setName(""); void qc.invalidateQueries({ queryKey: ["delivery-keys"] }); },
    onError: (e) => toast.error("Couldn’t create key", (e).message),
  });
  const rename = useMutation({
    mutationFn: (v: { id: number; name: string }) => api.renameDeliveryKey(v.id, v.name),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["delivery-keys"] }); setEditing(null); toast.success("Key renamed"); },
    onError: (e) => toast.error("Couldn’t rename", (e).message),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.revokeDeliveryKey(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["delivery-keys"] }); toast.success("Key revoked"); },
    onError: (e) => toast.error("Couldn’t revoke", (e).message),
  });

  return (
    <PanelShell
      hint="Public keys read published content; preview keys read drafts. The secret is shown once at creation."
      action={
        <div className="flex items-center gap-1.5">
          <input className="field-input" placeholder="Key name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Key name" />
          <select className="field-input" value={type} onChange={(e) => setType(oneOf(KEY_TYPES, e.target.value))} aria-label="Key type">
            <option value="public">public</option>
            <option value="preview">preview</option>
          </select>
          <button className="btn-subtle px-2 py-1 text-xs" onClick={() => create.mutate()}><Icon.Plus width={14} height={14} /> Create</button>
        </div>
      }
    >
      {created && (
        <div className="border-b border-line bg-accent/5 px-4 py-3 text-sm">
          <div className="mb-1 text-xs font-semibold text-accent-700">Copy this key now — it won’t be shown again:</div>
          <code className="block break-all rounded bg-line/60 px-2 py-1 font-mono text-xs">{created}</code>
          <button className="mt-1 text-xs text-muted hover:text-fg" onClick={() => setCreated(null)}>Dismiss</button>
        </div>
      )}
      {(keys.data ?? []).map((k) => (
        <div key={k.id} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <Icon.Api width={15} height={15} className="shrink-0 text-muted" />
          {editing?.id === k.id ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => { e.preventDefault(); if (editing.name.trim()) rename.mutate({ id: k.id, name: editing.name.trim() }); }}
            >
              <input ref={editKeyRef} className="field-input" value={editing.name} aria-label="Key name"
                onChange={(e) => setEditing({ id: k.id, name: e.target.value })} />
              <button className="btn-primary px-2 py-0.5 text-xs" disabled={rename.isPending}>Save</button>
              <button type="button" className="btn-ghost px-2 py-0.5 text-xs" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          ) : (
            <>
              <span className="font-medium text-fg">{k.name}</span>
              {!k.revokedAt && (
                <button className="rounded px-1 text-xs text-accent-700 hover:bg-accent/10" title="Rename" aria-label={`Rename ${k.name}`} onClick={() => setEditing({ id: k.id, name: k.name })}>
                  <Icon.Edit width={13} height={13} />
                </button>
              )}
            </>
          )}
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{k.keyPrefix}…</code>
          <Badge tone={k.type === "preview" ? "caution" : "positive"}>{k.type}</Badge>
          {k.revokedAt ? <Badge tone="default">revoked</Badge> : null}
          {!k.revokedAt && (
            <button className="ml-auto rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => { if (confirm(`Revoke “${k.name}”?`)) revoke.mutate(k.id); }}>Revoke</button>
          )}
        </div>
      ))}
      {keys.data?.length === 0 && <p className="p-4 text-sm text-muted">No delivery keys.</p>}
    </PanelShell>
  );
}
