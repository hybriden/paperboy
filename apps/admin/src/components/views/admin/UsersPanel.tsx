import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type ManagedUser } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { useUser } from "../../../lib/user.js";
import { Badge } from "../../ui/badge.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";
import { UserDialog } from "./UserDialog.js";

/* --------------------------------- Users ---------------------------------- */
export function UsersPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useUser();
  // An every-site Admin manages everyone; a site Admin only this site's members.
  const everySite = user.permissions.includes("user.manage");
  const users = useQuery({ queryKey: ["users"], queryFn: ({ signal }) => api.users(signal) });
  const pages = useQuery({ queryKey: ["pages"], queryFn: ({ signal }) => api.pages(signal) });
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites() });
  const siteList = sites.data?.sites ?? [];
  const activeSite = siteList.find((x) => x.id === sites.data?.activeSiteId);
  const siteName = (id: string) => siteList.find((x) => x.id === id)?.name ?? id;
  const [dialog, setDialog] = useState<{ mode: "create" } | { mode: "edit"; user: ManagedUser } | null>(null);

  const del = useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["users"] }); toast.success("User deleted"); },
    onError: (e) => toast.error("Couldn’t delete", (e).message),
  });
  const unlock = useMutation({
    mutationFn: (id: string) => api.unlockUser(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["users"] }); toast.success("Account unlocked", "They can sign in again."); },
    onError: (e) => toast.error("Couldn’t unlock", (e).message),
  });

  return (
    <PanelShell
      hint={everySite
        ? "Roles apply in every site, or in one site you pick. A one-site Admin manages that site’s users, keys and settings — never other sites, the content model or instance settings."
        : `The people who work in ${activeSite?.name ?? "this site"}. Roles you give apply in this site only.`}
      action={<button className="btn-subtle px-2 py-1 text-xs" onClick={() => setDialog({ mode: "create" })}><Icon.Plus width={14} height={14} /> {everySite ? "New user" : "Add user"}</button>}
    >
      {(users.data ?? []).map((u) => (
        <div key={u.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <span className="font-medium text-fg">{u.name}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{u.email}</code>
          <span className="flex flex-wrap gap-1">
            {u.roles.map((r) => <Badge key={r} tone="primary">{r}{u.siteRoles.length > 0 || !everySite ? " · every site" : ""}</Badge>)}
            {u.siteRoles.map((g) => <Badge key={`${g.siteId}:${g.role}`} tone="default">{g.role}{everySite ? ` · ${siteName(g.siteId)}` : ""}</Badge>)}
          </span>
          {u.sections.length > 0 && <span className="text-[11px] text-muted">· {u.sections.length} section(s)</span>}
          {u.locked && <Badge tone="caution">locked</Badge>}
          <div className="ml-auto flex gap-1">
            {u.locked && everySite && (
              <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" aria-label={`Unlock ${u.email}`} disabled={unlock.isPending} onClick={() => unlock.mutate(u.id)}>Unlock</button>
            )}
            <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => setDialog({ mode: "edit", user: u })}>Edit</button>
            {everySite && (
              <button className="rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => { if (confirm(`Delete ${u.email}?`)) del.mutate(u.id); }}>Delete</button>
            )}
          </div>
        </div>
      ))}
      {users.data?.length === 0 && <p className="p-4 text-sm text-muted">No users.</p>}
      {dialog && (
        <UserDialog
          dialog={dialog}
          pages={pages.data ?? []}
          sites={everySite ? siteList : null}
          siteId={sites.data?.activeSiteId ?? ""}
          siteName={activeSite?.name ?? "this site"}
          onClose={() => setDialog(null)}
          onSaved={() => { void qc.invalidateQueries({ queryKey: ["users"] }); setDialog(null); }}
        />
      )}
    </PanelShell>
  );
}
