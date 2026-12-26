import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { useUser } from "../../../lib/user.js";
import { Badge } from "../../ui/badge.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* ------------------------------- Languages -------------------------------- */
export function LanguagesPanel() {
  const { user } = useUser();
  const canManage = user.permissions.includes("contenttype.manage");
  const qc = useQueryClient();
  const toast = useToast();
  // Managers see every locale (incl. disabled) so they can re-enable/remove them; others get the live set.
  const locales = useQuery({
    queryKey: ["locales", canManage ? "all" : "enabled"],
    queryFn: ({ signal }) => (canManage ? api.localesAll(signal) : api.locales(signal)),
  });
  const list = locales.data ?? [];

  const [code, setCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [fallback, setFallback] = useState("");
  const [editing, setEditing] = useState<{ code: string; displayName: string; fallback: string } | null>(null);
  const editNameRef = useRef<HTMLInputElement>(null);
  const editingCode = editing?.code;
  useEffect(() => { if (editingCode) editNameRef.current?.focus(); }, [editingCode]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["locales"] });
  const create = useMutation({
    mutationFn: () => api.createLocale({ code: code.trim(), displayName: displayName.trim(), fallbackLocaleCode: fallback || null }),
    onSuccess: () => { setCode(""); setDisplayName(""); setFallback(""); void invalidate(); toast.success("Language added"); },
    onError: (e) => toast.error("Couldn’t add language", (e).message),
  });
  const update = useMutation({
    mutationFn: (v: { code: string; patch: { displayName?: string; fallbackLocaleCode?: string | null; enabled?: boolean; isDefault?: true } }) =>
      api.updateLocale(v.code, v.patch),
    onSuccess: () => { void invalidate(); setEditing(null); toast.success("Language updated"); },
    onError: (e) => toast.error("Couldn’t update", (e).message),
  });
  const del = useMutation({
    mutationFn: (c: string) => api.deleteLocale(c),
    onSuccess: () => { void invalidate(); toast.success("Language deleted"); },
    onError: (e) => toast.error("Couldn’t delete", (e).message),
  });

  return (
    <PanelShell
      hint={`Document-level localization with a per-locale fallback chain.${canManage ? "" : " Read-only: your role can’t change languages."}`}
      action={
        canManage ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => { e.preventDefault(); if (code.trim() && displayName.trim()) create.mutate(); }}
          >
            <input className="field-input" style={{ width: 64 }} placeholder="code" value={code} onChange={(e) => setCode(e.target.value)} aria-label="Language code" />
            <input className="field-input" placeholder="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} aria-label="Display name" />
            <select className="field-input" value={fallback} onChange={(e) => setFallback(e.target.value)} aria-label="Fallback language">
              <option value="">no fallback</option>
              {list.map((l) => <option key={l.code} value={l.code}>↳ {l.code}</option>)}
            </select>
            <button className="btn-subtle px-2 py-1 text-xs" disabled={create.isPending || !code.trim() || !displayName.trim()}><Icon.Plus width={14} height={14} /> Add</button>
          </form>
        ) : undefined
      }
    >
      {list.map((l) => (
        <div key={l.code} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          {editing?.code === l.code ? (
            <form
              className="flex flex-1 items-center gap-1.5"
              onSubmit={(e) => { e.preventDefault(); if (editing.displayName.trim()) update.mutate({ code: l.code, patch: { displayName: editing.displayName.trim(), fallbackLocaleCode: editing.fallback || null } }); }}
            >
              <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{l.code}</code>
              <input ref={editNameRef} className="field-input" value={editing.displayName} aria-label="Display name" onChange={(e) => setEditing({ ...editing, displayName: e.target.value })} />
              <select className="field-input" value={editing.fallback} aria-label="Fallback language" onChange={(e) => setEditing({ ...editing, fallback: e.target.value })}>
                <option value="">no fallback</option>
                {list.filter((o) => o.code !== l.code).map((o) => <option key={o.code} value={o.code}>↳ {o.code}</option>)}
              </select>
              <button className="btn-primary px-2 py-0.5 text-xs" disabled={update.isPending || !editing.displayName.trim()}>Save</button>
              <button type="button" className="btn-ghost px-2 py-0.5 text-xs" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          ) : (
            <>
              <span className="font-medium text-fg">{l.displayName}</span>
              <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{l.code}</code>
              {l.isDefault && <Badge tone="primary">default</Badge>}
              {!l.enabled && <Badge tone="default">disabled</Badge>}
              {l.fallbackLocaleCode && <span className="text-xs text-muted">falls back → {l.fallbackLocaleCode}</span>}
              {canManage && (
                <div className="ml-auto flex items-center gap-1">
                  <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => setEditing({ code: l.code, displayName: l.displayName, fallback: l.fallbackLocaleCode ?? "" })}>Edit</button>
                  {!l.isDefault && l.enabled && (
                    <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" disabled={update.isPending} onClick={() => update.mutate({ code: l.code, patch: { isDefault: true } })}>Make default</button>
                  )}
                  {!l.isDefault && (
                    <button className="rounded px-2 py-0.5 text-xs text-muted hover:bg-line/60" disabled={update.isPending} onClick={() => update.mutate({ code: l.code, patch: { enabled: !l.enabled } })}>
                      {l.enabled ? "Disable" : "Enable"}
                    </button>
                  )}
                  {!l.isDefault && (
                    <button className="rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => { if (confirm(`Delete language “${l.displayName}” (${l.code})? This can’t be undone.`)) del.mutate(l.code); }}>Delete</button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ))}
      {list.length === 0 && <p className="p-4 text-sm text-muted">No languages.</p>}
    </PanelShell>
  );
}
