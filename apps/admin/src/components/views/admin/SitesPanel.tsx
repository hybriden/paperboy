import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { slugifyValue } from "@paperboy/shared";
import { ACTIVE_SITE_KEY, api, type SiteRow } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { switchSite } from "../../SiteSwitcher.js";
import { Badge } from "../../ui/badge.js";
import { Callout } from "../../ui/callout.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

const isSlug = (s: string) => s !== "" && s === slugifyValue(s);

/** Instance → Sites: every site's name and slug, which one is active, add and delete. */
export function SitesPanel() {
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites() });
  const [wizard, setWizard] = useState(false);

  const activeId = sites.data?.activeSiteId;
  const activeDefaultLocale = sites.data?.sites.find((x) => x.id === activeId)?.defaultLocale ?? "en";

  return (
    <PanelShell
      hint="Each site has its own content, media, delivery keys and URLs. “Active” is the site the content editor works in; its URLs and public files are under Site → General."
      action={<button className="btn-subtle px-2 py-1 text-xs" onClick={() => setWizard(true)}><Icon.Plus width={14} height={14} /> Add site</button>}
    >
      {sites.data?.sites.map((s) => (
        <SiteIdentityRow key={s.id} site={s} active={s.id === activeId} />
      ))}
      {wizard && <CreateSiteWizard defaultLocale={activeDefaultLocale} onClose={() => setWizard(false)} />}
    </PanelShell>
  );
}

/** Two-step "Add a site" wizard: name + slug, then default language (+ optional
 *  preview URL). Keeps creation guided instead of a single bare name field. */
function CreateSiteWizard({ defaultLocale, onClose }: { defaultLocale: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const locales = useQuery({ queryKey: ["locales"], queryFn: ({ signal }) => api.locales(signal) });

  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState("");
  const [slugEdited, setSlugEdited] = useState<string | null>(null);
  const autoSlug = slugifyValue(name);
  const slug = slugEdited ?? autoSlug;
  const [locale, setLocale] = useState(defaultLocale);
  const [previewUrl, setPreviewUrl] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  const slugValid = isSlug(slug);
  const canNext = name.trim().length > 0 && slugValid;

  const create = useMutation({
    mutationFn: async () => {
      const site = await api.createSite({ slug, name: name.trim(), defaultLocale: locale });
      const url = previewUrl.trim();
      if (url) await api.setPreviewUrl(url, site.id);
      return site;
    },
    onSuccess: (site) => {
      void qc.invalidateQueries({ queryKey: ["sites"] });
      toast.success("Site created", `“${site.name}” is ready — make it active to add content.`);
      onClose();
    },
    onError: (e) => toast.error("Couldn’t create site", (e).message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Add a site"
        description={step === 1 ? "Step 1 of 2 — name your site." : "Step 2 of 2 — choose its default language."}
        className="w-[min(520px,94vw)]"
      >
        {step === 1 ? (
          <div className="flex flex-col gap-3">
            <label className="text-sm">
              <span className="field-label">Site name</span>
              <input ref={nameRef} aria-label="Site name" className="field-input" placeholder="Brand B" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && canNext) setStep(2); }} />
            </label>
            <label className="text-sm">
              <span className="field-label">Short name</span>
              <input aria-label="Short name" className="field-input" value={slug} onChange={(e) => setSlugEdited(e.target.value.toLowerCase())} />
              {slug.length > 0 && !slugValid ? (
                <span className="mt-1 block text-xs text-danger">Lowercase letters, numbers and single hyphens only (e.g. “brand-b”).</span>
              ) : (
                <span className="mt-1 block text-xs text-muted">Picks this site from MCP and agents (<code>site: "{slug || "brand-b"}"</code>). Not part of any URL.</span>
              )}
            </label>
            <div className="mt-2 flex justify-end gap-2">
              <button className="btn-subtle" onClick={onClose}>Cancel</button>
              <button className="btn-primary" disabled={!canNext} onClick={() => setStep(2)}>Next</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="text-sm">
              <span className="field-label">Default language</span>
              <select className="field-input" value={locale} onChange={(e) => setLocale(e.target.value)}>
                {locales.data?.map((l) => (
                  <option key={l.code} value={l.code}>{l.displayName} ({l.code})</option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="field-label">Preview URL <span className="text-muted">(optional)</span></span>
              <input aria-label="Preview URL" className="field-input" type="url" inputMode="url" placeholder="https://brand-b.example" value={previewUrl} onChange={(e) => setPreviewUrl(e.target.value)} />
              <span className="mt-1 block text-xs text-muted">The front-end origin previews load from. You can set this later.</span>
            </label>
            <div className="mt-2 flex items-center justify-between gap-2">
              <button className="btn-subtle" onClick={() => setStep(1)}>Back</button>
              <div className="flex gap-2">
                <button className="btn-subtle" onClick={onClose}>Cancel</button>
                <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>{create.isPending ? "Creating…" : "Create site"}</button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** One row in Instance → Sites: name and slug edited in place, make active, delete.
 *  Writes target THIS site (per-call x-paperboy-site override), not the working site. */
function SiteIdentityRow({ site, active }: { site: SiteRow; active: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const saved = `${site.name}\u0000${site.slug}`;
  const [name, setName] = useState(site.name);
  const [slug, setSlug] = useState(site.slug);
  // React's documented "adjust state when a prop changes", which needs a value
  // React itself tracks: a render-phase ref write is invisible to it.
  const [lastSaved, setLastSaved] = useState(saved);
  if (lastSaved !== saved) {
    setLastSaved(saved);
    setName(site.name);
    setSlug(site.slug);
  }
  const slugValid = isSlug(slug.trim());
  const dirty = name.trim() !== site.name || slug.trim() !== site.slug;
  const invalid = !name.trim() || !slugValid;

  const save = useMutation({
    mutationFn: () => api.renameSite(site.id, { name: name.trim(), slug: slug.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sites"] });
      void qc.invalidateQueries({ queryKey: ["site"] });
      toast.success("Site saved", name.trim());
    },
    onError: (e) => toast.error("Couldn’t save site", (e).message),
  });

  return (
    <form className="flex flex-col gap-2 border-b border-line p-4 last:border-0" onSubmit={(e) => { e.preventDefault(); if (dirty && !invalid) save.mutate(); }}>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm" style={{ minWidth: 180 }}>
          <span className="field-label">Name</span>
          <input aria-label="Site name" className="field-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="text-sm" style={{ minWidth: 140 }}>
          <span className="field-label">Short name</span>
          <input aria-label="Site short name" title="Picks this site from MCP and agents. Not part of any URL." className="field-input" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} />
        </label>
        {active ? (
          <Badge tone="primary">active</Badge>
        ) : (
          <button type="button" className="text-xs text-accent hover:underline" onClick={() => switchSite(site.id)}>Make active</button>
        )}
        <div className="ml-auto flex items-center gap-3">
          {site.id !== "site_default" && (
            <button type="button" className="text-xs text-danger hover:underline" onClick={() => setDeleting(true)}>Delete site…</button>
          )}
          <button className="btn-primary" disabled={!dirty || invalid || save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
        </div>
      </div>
      {/* Below the row, not inside the slug column — an in-column error makes
          that column taller and shoves the whole items-end row out of line. */}
      {slug.trim() !== "" && !slugValid && (
        <p className="text-xs text-danger">Short name: lowercase letters, numbers and single hyphens only.</p>
      )}
      {deleting && <DeleteSiteDialog site={site} active={active} onClose={() => setDeleting(false)} />}
    </form>
  );
}

/** Deleting a site wipes all of its content, media and delivery keys, so the
 *  confirm dialog requires typing the site's name before the button arms. */
function DeleteSiteDialog({ site, active, onClose }: { site: SiteRow; active: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const armed = typed.trim() === site.name;
  const confirmRef = useRef<HTMLInputElement>(null);
  useEffect(() => { confirmRef.current?.focus(); }, []);

  const del = useMutation({
    mutationFn: () => api.deleteSite(site.id, site.slug),
    onSuccess: (r) => {
      if (active) {
        // The working site is gone — fall back to the Default site and reload.
        localStorage.removeItem(ACTIVE_SITE_KEY);
        window.location.href = "/settings";
        return;
      }
      void qc.invalidateQueries({ queryKey: ["sites"] });
      toast.success("Site deleted", `“${site.name}” removed (${r.contentItems} content items, ${r.assets} media files).`);
      onClose();
    },
    onError: (e) => toast.error("Couldn’t delete site", (e).message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Delete site" description={`Permanently delete “${site.name}” and everything in it.`} size="md">
        <div className="flex flex-col gap-3">
          <Callout tone="critical">
            This deletes <strong>all content, media and delivery keys</strong> belonging to “{site.name}”, including its trash.
            This cannot be undone.
          </Callout>
          <label className="text-sm">
            <span className="field-label">Type <strong>{site.name}</strong> to confirm</span>
            <input ref={confirmRef} aria-label={`Type ${site.name} to confirm`} className="field-input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={site.name} />
          </label>
          <div className="mt-1 flex justify-end gap-2">
            <button type="button" className="btn-subtle" onClick={onClose}>Cancel</button>
            <button type="button" className="btn-danger" disabled={!armed || del.isPending} onClick={() => del.mutate()}>
              {del.isPending ? "Deleting…" : "Delete site"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
