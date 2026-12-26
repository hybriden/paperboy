import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { LocalePrefix, trimTrailingSlashes } from "@paperboy/shared";
import { api, type EditableSeoFile, type SiteRow } from "../../../lib/api.js";
import { oneOf } from "../../../lib/narrow.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/** Site → General: the ACTIVE site's preview and public URLs, start page and public files. */
export function SiteGeneralPanel() {
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites() });
  const site = sites.data?.sites.find((x) => x.id === sites.data?.activeSiteId);
  return (
    <PanelShell hint={site ? `Settings for ${site.name}. Switch site at the top to edit another.` : undefined}>
      {site && <SiteSettingsForm key={site.id} site={site} />}
    </PanelShell>
  );
}

const LOCALE_PREFIXES = LocalePrefix.options;
const SEO_FILES: EditableSeoFile[] = ["robotsExtra", "llmsSummary", "llmsOverride", "securityContact", "securityPolicyUrl", "securityLanguages"];

/** The per-site public-files draft (robots/llms/security.txt config), "" = unset. */
const filesOf = (s: SiteRow): Record<EditableSeoFile, string> => ({
  robotsExtra: s.seoFiles.robotsExtra ?? "",
  llmsSummary: s.seoFiles.llmsSummary ?? "",
  llmsOverride: s.seoFiles.llmsOverride ?? "",
  securityContact: s.seoFiles.securityContact ?? "",
  securityPolicyUrl: s.seoFiles.securityPolicyUrl ?? "",
  securityLanguages: s.seoFiles.securityLanguages ?? "",
});

interface SiteDraft {
  previewUrl: string;
  startPageId: string;
  canonicalUrl: string;
  localePrefix: SiteRow["localePrefix"];
  files: Record<EditableSeoFile, string>;
  indexNow: boolean;
}

const draftOf = (site: SiteRow): SiteDraft => ({
  previewUrl: site.previewBaseUrl ?? "",
  startPageId: site.startPageId ?? "",
  canonicalUrl: site.canonicalBaseUrl ?? "",
  localePrefix: site.localePrefix,
  files: filesOf(site),
  indexNow: Boolean(site.seoFiles.indexNowKey),
});

type PublicFilesPatch = Parameters<typeof api.setPublicFiles>[0];

/** What differs from the saved site; `publicFiles` holds only the changed keys, null when there are none. */
function changesOf(site: SiteRow, draft: SiteDraft): { preview: boolean; start: boolean; publicFiles: PublicFilesPatch | null } {
  const saved = draftOf(site);
  const publicFiles: PublicFilesPatch = {};
  if (draft.canonicalUrl.trim() !== saved.canonicalUrl) publicFiles.canonicalBaseUrl = draft.canonicalUrl.trim() || null;
  if (draft.localePrefix !== saved.localePrefix) publicFiles.localePrefix = draft.localePrefix;
  if (draft.indexNow !== saved.indexNow) publicFiles.indexNow = draft.indexNow;
  for (const k of SEO_FILES) {
    if (draft.files[k].trim() !== saved.files[k]) publicFiles[k] = draft.files[k].trim() || null;
  }
  return {
    preview: draft.previewUrl.trim() !== saved.previewUrl,
    start: draft.startPageId !== saved.startPageId,
    publicFiles: Object.keys(publicFiles).length > 0 ? publicFiles : null,
  };
}

/** Generated public files (robots/sitemap/llms/security.txt). */
function PublicFilesFields({ draft, onChange, indexNowKey }: { draft: SiteDraft; onChange: (p: Partial<SiteDraft>) => void; indexNowKey: SiteRow["seoFiles"]["indexNowKey"] }) {
  const { files } = draft;
  const setFile = (k: EditableSeoFile, v: string) => onChange({ files: { ...files, [k]: v } });
  return (
    <details className="rounded-(--radius) border border-line bg-panel/40">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fg">
        Public files <span className="text-xs font-normal text-muted">robots.txt · sitemap.xml · llms.txt · security.txt</span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line p-3">
        <p className="text-xs text-muted">
          Generated from published content + these settings, served by the Delivery API
          (<code>/api/v1/delivery/robots.txt</code> etc.) — the frontend proxies each path through its own origin, so
          they never go stale on publish. <code>apps/web</code> is the reference.
        </p>
        <label className="text-sm">
          <span className="field-label">robots.txt extras</span>
          <textarea aria-label="robots.txt extras" className="field-textarea font-mono text-xs" rows={3} placeholder={"User-agent: GPTBot\nAllow: /"} value={files.robotsExtra} onChange={(e) => setFile("robotsExtra", e.target.value)} />
          <span className="mt-1 block text-xs text-muted">Appended verbatim after the default allow-all (e.g. AI-crawler rules). The sitemap pointer is added automatically.</span>
        </label>
        <label className="text-sm">
          <span className="field-label">llms.txt summary</span>
          <textarea aria-label="llms.txt summary" className="field-textarea text-xs" rows={2} placeholder="One-paragraph description of the site for AI assistants." value={files.llmsSummary} onChange={(e) => setFile("llmsSummary", e.target.value)} />
          <span className="mt-1 block text-xs text-muted">The blockquote under the H1; the page list is generated from published pages (teaser/meta description as each page’s blurb).</span>
        </label>
        <label className="text-sm">
          <span className="field-label">llms.txt override <span className="text-muted">(optional)</span></span>
          <textarea aria-label="llms.txt override" className="field-textarea font-mono text-xs" rows={3} placeholder="# Site name…  (full markdown — replaces generation entirely)" value={files.llmsOverride} onChange={(e) => setFile("llmsOverride", e.target.value)} />
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grow text-sm" style={{ minWidth: 220 }}>
            <span className="field-label">security.txt contact</span>
            <input aria-label="security.txt contact" className="field-input" placeholder="security@example.com" value={files.securityContact} onChange={(e) => setFile("securityContact", e.target.value)} />
          </label>
          <label className="grow text-sm" style={{ minWidth: 220 }}>
            <span className="field-label">Policy URL <span className="text-muted">(optional)</span></span>
            <input aria-label="security.txt policy URL" className="field-input" type="url" inputMode="url" placeholder="https://example.com/security-policy" value={files.securityPolicyUrl} onChange={(e) => setFile("securityPolicyUrl", e.target.value)} />
          </label>
          <label className="text-sm" style={{ minWidth: 140 }}>
            <span className="field-label">Languages <span className="text-muted">(optional)</span></span>
            <input aria-label="security.txt preferred languages" className="field-input" placeholder="en, no" value={files.securityLanguages} onChange={(e) => setFile("securityLanguages", e.target.value)} />
          </label>
        </div>
        <p className="text-xs text-muted">
          security.txt (RFC 9116) is served only when a contact is set; Expires is kept fresh automatically (rolling
          180 days) since the file is generated on request.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" aria-label="IndexNow" className="mt-0.5" checked={draft.indexNow} onChange={(e) => onChange({ indexNow: e.target.checked })} />
          <span>
            <span className="field-label">IndexNow</span>
            <span className="block text-xs text-muted">
              Tells Bing, Yandex, Seznam, Naver and Yep within seconds when a page is published, moved, unpublished or
              trashed (not Google, which doesn’t take part). Needs the canonical base URL, and your frontend must serve
              <code> /indexnow.txt</code> from <code>/api/v1/delivery/indexnow.txt</code>.
              {indexNowKey && <> Key: <code>{indexNowKey}</code></>}
            </span>
          </span>
        </label>
      </div>
    </details>
  );
}

/** The active site's preview URL, public URL, language in URLs, public files and
 *  start page, persisted by a SINGLE Save button. */
function SiteSettingsForm({ site }: { site: SiteRow }) {
  const toast = useToast();
  const qc = useQueryClient();

  // One editable draft per field, seeded from the site; resynced when the saved
  // site changes (keyed by the values we last persisted).
  const saved = `${site.previewBaseUrl ?? ""}\u0000${site.startPageId ?? ""}\u0000${site.canonicalBaseUrl ?? ""}\u0000${site.localePrefix}\u0000${JSON.stringify(site.seoFiles)}`;
  const [draft, setDraft] = useState(() => draftOf(site));
  const patch = (p: Partial<SiteDraft>) => setDraft((old) => ({ ...old, ...p }));
  const [lastSaved, setLastSaved] = useState(saved);
  if (lastSaved !== saved) {
    // The site changed under us (after a save elsewhere) — resync the draft.
    setLastSaved(saved);
    setDraft(draftOf(site));
  }

  const pages = useQuery({ queryKey: ["pages", site.id], queryFn: ({ signal }) => api.pages(signal, site.id) });

  const changes = changesOf(site, draft);
  const dirty = changes.preview || changes.start || changes.publicFiles !== null;

  const save = useMutation({
    mutationFn: async () => {
      // Persist only what changed, in one user action.
      if (changes.preview) await api.setPreviewUrl(draft.previewUrl.trim(), site.id);
      if (changes.start) await api.setStartPage(draft.startPageId || null, site.id);
      if (changes.publicFiles) await api.setPublicFiles(changes.publicFiles, site.id);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sites"] });
      void qc.invalidateQueries({ queryKey: ["site"] });
      toast.success("Site saved", site.name);
    },
    onError: (e) => toast.error("Couldn’t save site", (e).message),
  });

  return (
    <form className="flex flex-col gap-3 p-4" onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate(); }}>
      {/* preview URL */}
      <label className="text-sm">
        <span className="field-label">Preview base URL</span>
        <input aria-label="Preview base URL" className="field-input" type="url" inputMode="url" placeholder="https://example.com" value={draft.previewUrl} onChange={(e) => patch({ previewUrl: e.target.value })} />
        <span className="mt-1 block text-xs text-muted">
          Preview opens <code>{trimTrailingSlashes(draft.previewUrl || "<origin>")}/&lt;locale&gt;&lt;path&gt;?pbt=…</code> (a short-lived preview token). Empty = no side-by-side preview.
          With more than one site, give this site&apos;s frontend its id, <code>{site.id}</code> (<code>PAPERBOY_SITE_ID</code>), so it accepts only this site&apos;s previews.
        </span>
      </label>

      {/* canonical public origin */}
      <label className="text-sm">
        <span className="field-label">Canonical base URL</span>
        <input aria-label="Canonical base URL" className="field-input" type="url" inputMode="url" placeholder="https://www.example.com" value={draft.canonicalUrl} onChange={(e) => patch({ canonicalUrl: e.target.value })} />
        <span className="mt-1 block text-xs text-muted">
          The PUBLIC origin — absolute URLs in the generated sitemap.xml, robots.txt and llms.txt are built against it
          (the preview URL may point at staging).
        </span>
      </label>

      {/* how the frontend spells locales in URLs */}
      <label className="text-sm">
        <span className="field-label">Language in URLs</span>
        <select aria-label="Language in URLs" className="field-input" value={draft.localePrefix} onChange={(e) => patch({ localePrefix: oneOf(LOCALE_PREFIXES, e.target.value) })}>
          <option value="always">Always prefixed — /{site.defaultLocale}/about</option>
          <option value="except-default">No prefix for {site.defaultLocale} — /about (other languages keep theirs)</option>
        </select>
        <span className="mt-1 block text-xs text-muted">
          Must match how your frontend builds URLs. Redirects to pages and the generated sitemap.xml / llms.txt use it.
        </span>
      </label>

      <PublicFilesFields draft={draft} onChange={patch} indexNowKey={site.seoFiles.indexNowKey} />

      {/* start page */}
      <label className="text-sm" style={{ maxWidth: 420 }}>
        <span className="field-label">Start page (served at “/”)</span>
        <select className="field-input" value={draft.startPageId} onChange={(e) => patch({ startPageId: e.target.value })}>
          <option value="">— none —</option>
          {pages.data?.map((p) => (
            <option key={p.documentId} value={p.documentId}>{p.name}</option>
          ))}
        </select>
      </label>

      <div className="flex justify-end">
        <button className="btn-primary" disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
