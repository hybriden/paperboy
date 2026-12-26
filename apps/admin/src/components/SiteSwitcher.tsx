import { useQuery } from "@tanstack/react-query";
import { ACTIVE_SITE_KEY, api, getActiveSite, setActiveSite } from "../lib/api.js";
import { can, useUser } from "../lib/user.js";

const NEW_SITE = "__new__";

export function switchSite(id: string) {
  setActiveSite(id);
  localStorage.setItem(ACTIVE_SITE_KEY, id);
  window.location.href = "/edit";
}

export function SiteSwitcher() {
  const { user } = useUser();
  const canManage = can(user, "user.manage");
  const { data } = useQuery({ queryKey: ["sites"], queryFn: () => api.sites(), staleTime: 60_000 });

  if (!data) return null;
  const sites = data.sites;
  if (sites.length <= 1 && !canManage) return null;

  const active = getActiveSite() ?? data.activeSiteId;

  return (
    <label className="flex min-w-0 items-center gap-1.5" title="Active site">
      <span className="sr-only">Active site</span>
      <select
        value={active}
        onChange={(e) => {
          if (e.target.value === NEW_SITE) window.location.href = "/settings#sites";
          else if (e.target.value !== active) switchSite(e.target.value);
        }}
        className="min-w-0 max-w-[160px] truncate rounded-(--radius) border border-line bg-canvas px-2 py-1.5 text-sm text-fg hover:bg-line/60 focus:outline-hidden"
        aria-label="Active site"
      >
        {sites.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
        {canManage && <option value={NEW_SITE}>＋ New site…</option>}
      </select>
    </label>
  );
}
