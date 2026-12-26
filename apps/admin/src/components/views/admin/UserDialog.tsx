import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import type { RoleName } from "@paperboy/shared";
import { api, type ManagedUser, type SiteRow } from "../../../lib/api.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { useToast } from "../../ui/toast.js";

const ROLES: RoleName[] = ["Admin", "Editor", "Author", "Viewer"];

function RoleChips({ label, value, onToggle }: { label: string; value: RoleName[]; onToggle: (r: RoleName) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {ROLES.map((r) => (
        <button key={r} type="button" aria-pressed={value.includes(r)} onClick={() => onToggle(r)}
          className={`rounded-full border px-2.5 py-0.5 text-xs ${value.includes(r) ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:bg-line/60"}`}>{r}</button>
      ))}
    </div>
  );
}

const toggled = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

type SiteRoleGrant = ManagedUser["siteRoles"][number];
type PageOption = { documentId: string; name: string; parentId: string | null };

const rolesIn = (grants: SiteRoleGrant[], siteId: string): RoleName[] => grants.filter((g) => g.siteId === siteId).map((g) => g.role);

function toggleSiteRole(grants: SiteRoleGrant[], siteId: string, role: RoleName): SiteRoleGrant[] {
  const isGrant = (g: SiteRoleGrant) => g.siteId === siteId && g.role === role;
  return grants.some(isGrant) ? grants.filter((g) => !isGrant(g)) : [...grants, { siteId, role }];
}

function initialRoles(editing: ManagedUser | null, everySite: boolean, siteId: string): RoleName[] {
  if (!editing) return ["Author"];
  return everySite ? editing.roles : rolesIn(editing.siteRoles, siteId);
}

const isSectionScoped = (held: RoleName[]): boolean => held.includes("Author") && held.every((r) => r === "Author");

/** Only a site Admin may leave it empty: the person may already have an account. */
const isPasswordOk = (password: string, everySite: boolean): boolean => password.length >= 10 || (!everySite && password.length === 0);

function dialogWords(editing: ManagedUser | null, everySite: boolean, siteName: string) {
  const scope = everySite
    ? {
        description: "Assign roles in every site or per site; Authors are scoped to the sections you select.",
        password: "Temporary password (min 10)",
        roles: "Roles in every site",
      }
    : {
        description: `Roles apply in ${siteName} only. Removing every role takes them out of this site.`,
        password: "Temporary password (min 10; leave empty if they already have an account)",
        roles: `Roles in ${siteName}`,
      };
  if (editing) return { ...scope, title: `Edit ${editing.email}`, submit: "Save", done: "User updated" };
  return everySite
    ? { ...scope, title: "New user", submit: "Create user", done: "User created" }
    : { ...scope, title: `Add a user to ${siteName}`, submit: "Add user", done: "User added" };
}

interface Account {
  email: string;
  name: string;
  password: string;
}

const accountOf = (editing: ManagedUser | null): Account => ({ email: editing?.email ?? "", name: editing?.name ?? "", password: "" });

/** `passwordLabel` null = an existing user, whose password isn't set here. */
function AccountFields({ account, onChange, locked, passwordLabel }: { account: Account; onChange: (p: Partial<Account>) => void; locked: boolean; passwordLabel: string | null }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="text-sm"><span className="field-label">Email</span>
        <input aria-label="Email" className="field-input" type="email" value={account.email} disabled={locked} onChange={(e) => onChange({ email: e.target.value })} /></label>
      <label className="text-sm"><span className="field-label">Name</span>
        <input aria-label="Name" className="field-input" value={account.name} disabled={locked} onChange={(e) => onChange({ name: e.target.value })} /></label>
      {passwordLabel !== null && (
        <label className="col-span-2 text-sm"><span className="field-label">{passwordLabel}</span>
          <input aria-label="Temporary password" className="field-input" type="text" value={account.password} onChange={(e) => onChange({ password: e.target.value })} /></label>
      )}
    </div>
  );
}

function SiteRoles({ sites, value, onChange }: { sites: SiteRow[]; value: SiteRoleGrant[]; onChange: (next: SiteRoleGrant[]) => void }) {
  return (
    <div className="mt-3">
      <span className="field-label">Roles in one site</span>
      <div className="space-y-1.5 rounded border border-line p-2">
        {sites.map((x) => (
          <div key={x.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-32 truncate text-muted">{x.name}</span>
            <RoleChips label={`Roles in ${x.name}`} value={rolesIn(value, x.id)} onToggle={(r) => onChange(toggleSiteRole(value, x.id, r))} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SectionPicker({ pages, value, onChange }: { pages: PageOption[]; value: string[]; onChange: (next: string[]) => void }) {
  const topLevel = pages.filter((p) => p.parentId === null);
  return (
    <div className="mt-3">
      <span className="field-label">Sections (Author scope)</span>
      <div className="max-h-40 space-y-1 overflow-auto rounded border border-line p-2">
        {topLevel.map((p) => (
          <label key={p.documentId} className="flex items-center gap-2 text-sm">
            <input type="checkbox" aria-label={p.name} checked={value.includes(p.documentId)} onChange={() => onChange(toggled(value, p.documentId))} />
            <span>{p.name}</span>
          </label>
        ))}
        {topLevel.length === 0 && <p className="text-xs text-muted">No top-level pages to scope to.</p>}
      </div>
    </div>
  );
}

/**
 * `sites` is set for an every-site Admin, who picks roles for every site and per
 * site. A site Admin (`sites` null) picks roles in the active site only, and
 * can't change the account itself (name, email, password).
 */
export function UserDialog({
  dialog,
  pages,
  sites,
  siteId,
  siteName,
  onClose,
  onSaved,
}: {
  dialog: { mode: "create" } | { mode: "edit"; user: ManagedUser };
  pages: PageOption[];
  sites: SiteRow[] | null;
  siteId: string;
  siteName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const editing = dialog.mode === "edit" ? dialog.user : null;
  const everySite = sites !== null;
  const [account, setAccount] = useState(() => accountOf(editing));
  const { email, name, password } = account;
  // For a site Admin, `roles` are the roles in THIS site.
  const [roles, setRoles] = useState(() => initialRoles(editing, everySite, siteId));
  const [siteRoles, setSiteRoles] = useState<ManagedUser["siteRoles"]>(everySite ? (editing?.siteRoles ?? []) : []);
  const [sections, setSections] = useState<string[]>(editing?.sections ?? []);

  // Author is the only role that is section-scoped; site-wide roles ignore sections.
  const scoped = isSectionScoped([...roles, ...rolesIn(siteRoles, siteId)]);
  const words = dialogWords(editing, everySite, siteName);
  const lockedAccount = Boolean(editing) && !everySite;

  const save = useMutation({
    mutationFn: async () => {
      if (editing) await api.updateUser(editing.id, everySite ? { name, email, roles, siteRoles, sections } : { roles, sections });
      else await api.createUser({ email, name, password: password || undefined, roles, ...(everySite ? { siteRoles } : {}), sections });
    },
    onSuccess: () => { toast.success(words.done); onSaved(); },
    onError: (e) => toast.error("Couldn’t save user", (e).message),
  });
  const canSave = everySite ? roles.length + siteRoles.length > 0 : roles.length > 0 || Boolean(editing);
  const ready = canSave && email !== "" && (Boolean(editing) || isPasswordOk(password, everySite));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={words.title}
        description={words.description}
        size="lg"
      >
        <AccountFields account={account} onChange={(p) => setAccount((old) => ({ ...old, ...p }))} locked={lockedAccount} passwordLabel={editing ? null : words.password} />
        <div className="mt-3">
          <span className="field-label">{words.roles}</span>
          <RoleChips label={words.roles} value={roles} onToggle={(r) => setRoles((p) => toggled(p, r))} />
        </div>
        {everySite && sites.length > 1 && <SiteRoles sites={sites} value={siteRoles} onChange={setSiteRoles} />}
        {scoped && <SectionPicker pages={pages} value={sections} onChange={setSections} />}
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending || !ready} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : words.submit}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
