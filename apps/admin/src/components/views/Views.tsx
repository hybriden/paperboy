import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import type { Permission } from "@paperboy/shared";
import { type DashboardData, api } from "../../lib/api.js";
import { editPath } from "../../lib/edit-path.js";
import { Icon } from "../../lib/icons.js";
import { relativeTime } from "../../lib/relative-time.js";
import { useIsMobile } from "../../lib/useMediaQuery.js";
import { useAiEnabled } from "../../lib/useAiStatus.js";
import { useUser } from "../../lib/user.js";
import type { ShellOutlet } from "../Shell.js";
import { Dialog, DialogContent } from "../ui/dialog.js";
import { Badge } from "../ui/badge.js";
import { SkeletonRows } from "../ui/skeleton.js";
import { Surface } from "../ui/surface.js";
import { useToast } from "../ui/toast.js";
import { AiPanel, AuditPanel, MailPanel, ContentTypesPanel, DeliveryKeysPanel, FormSubmissionsPanel, LanguagesPanel, McpConnectionsPanel,
  AgentReviewPanel, McpTokensPanel, PasswordPanel, SiteGeneralPanel, SitesPanel, StockImagesPanel, TrashPanel, TypeTemplatesPanel, TwoFactorPanel, UsersPanel, WebhooksPanel } from "./AdminPanels.js";
import { RedirectsPanel } from "./RedirectsPanel.js";
import { ExperimentsPanel, experimentLink } from "./ExperimentsPanel.js";
import { experimentBadge } from "../../lib/experiments.js";

function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <Surface elevation={1} padding="lg">
      <div className="masthead tnum text-[2.5rem] leading-none text-fg">{value}</div>
      <div className="eyebrow mt-2.5">{label}</div>
    </Surface>
  );
}

function scheduleTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function DashSection({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-1 text-base font-semibold text-fg">{title}</h2>
      {hint && <p className="mb-2 text-sm text-muted">{hint}</p>}
      <Surface elevation={1} className="overflow-hidden">{children}</Surface>
    </section>
  );
}

function EmptyRow({ children }: { children: React.ReactNode }) {
  return <p className="p-5 text-sm text-muted">{children}</p>;
}

/** The alt-text gaps, fixable IN PLACE: click a thumbnail, write (or generate)
 *  the alt text, save — without leaving the dashboard. */
function AltTextGaps({ images, total }: { images: DashboardData["imagesMissingAlt"]; total: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const aiEnabled = useAiEnabled();
  const [editing, setEditing] = useState<DashboardData["imagesMissingAlt"][number] | null>(null);
  const [alt, setAlt] = useState("");
  const altRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (editing) altRef.current?.focus(); }, [editing]);

  const save = useMutation({
    mutationFn: (v: { id: string; alt: string }) => api.updateAssetAlt(v.id, v.alt),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      void qc.invalidateQueries({ queryKey: ["assets"] });
      setEditing(null);
      toast.success("Alt text saved");
    },
    onError: (e) => toast.error("Couldn’t save alt text", (e).message),
  });
  const describe = useMutation({
    mutationFn: (id: string) => api.aiAltText(id),
    onSuccess: (r) => setAlt(r.result),
    onError: (e) => toast.error("Couldn’t describe the image", (e).message),
  });

  return (
    <div className="border-b border-line last:border-0">
      <div className="flex items-center gap-3 bg-canvas/50 px-4 py-2 text-sm">
        <span className="tnum text-base font-semibold text-fg">{total}</span>
        <span className="min-w-0 flex-1 truncate text-fg">{total === 1 ? "image without alt text" : "images without alt text"}</span>
        <span className="text-xs text-muted">click to fix</span>
      </div>
      <div className="flex flex-wrap gap-2 px-4 py-3">
        {images.map((img) => (
          <button
            key={img.documentId}
            type="button"
            className="h-16 w-16 overflow-hidden rounded border border-line transition-shadow hover:ring-2 hover:ring-accent"
            aria-label="Add alt text"
            title={`${img.filename} — add alt text`}
            onClick={() => { setEditing(img); setAlt(""); }}
          >
            <img src={img.url} alt="" className="h-full w-full object-cover" />
          </button>
        ))}
        {total > images.length && <span className="self-center text-xs text-muted">+ {total - images.length} more</span>}
      </div>
      {editing && (
        <Dialog open onOpenChange={(o) => !o && setEditing(null)}>
          <DialogContent title="Add alt text" description={editing.filename} size="sm">
            <img src={editing.url} alt="" className="mb-3 max-h-48 w-full rounded border border-line object-contain" />
            <div className="flex items-center justify-between">
              <label className="field-label" htmlFor="dash-alt">Alt text (accessibility)</label>
              {aiEnabled && (
                <button
                  type="button"
                  className="btn-subtle px-1.5 py-0.5 text-[11px]"
                  disabled={describe.isPending}
                  title="Describe the image with AI"
                  onClick={() => describe.mutate(editing.documentId)}
                >
                  {describe.isPending ? "Looking…" : "Describe image"}
                </button>
              )}
            </div>
            <input id="dash-alt" ref={altRef} aria-label="Alt text" className="field-input mb-4" value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="Describe the image" />
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn-primary" disabled={save.isPending || !alt.trim()} onClick={() => save.mutate({ id: editing.documentId, alt: alt.trim() })}>
                Save
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

interface DashSectionProps {
  /** Undefined until the dashboard has loaded. */
  data: DashboardData | undefined;
  loading: boolean;
}

/** What was I doing? Unpublished drafts, newest edits first. */
function InProgress({ data: d, loading }: DashSectionProps) {
  const navigate = useNavigate();
  return (
    <DashSection title="In progress" hint="Drafts with unpublished changes — click to resume.">
      {loading && <SkeletonRows rows={3} />}
      {d && d.wip.length === 0 && <EmptyRow>Nothing in progress — every change is published.</EmptyRow>}
      {d?.wip.map((w) => (
        <button
          key={`${w.documentId}:${w.locale}`}
          onClick={() => navigate(editPath(w.documentId, w.locale))}
          className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left text-sm transition-colors last:border-0 hover:bg-canvas"
        >
          {w.kind === "block" ? <Icon.Block width={16} height={16} className="shrink-0 text-muted" /> : <Icon.File width={16} height={16} className="shrink-0 text-muted" />}
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{w.name}</span>
          <span className="hidden font-mono text-xs text-muted sm:inline">{w.locale}</span>
          <Badge tone={w.change === "new" ? "caution" : "primary"}>{w.change === "new" ? "draft" : "edited"}</Badge>
          <span className="tnum w-20 shrink-0 text-right text-xs text-muted">{relativeTime(w.at)}</span>
        </button>
      ))}
      {d && d.wipTotal > d.wip.length && (
        <p className="border-t border-line px-4 py-2 text-xs text-muted">+ {d.wipTotal - d.wip.length} more drafts</p>
      )}
    </DashSection>
  );
}

/** Timed go-lives and expiries — the invisible queue, made visible. */
function Scheduled({ data: d, loading }: DashSectionProps) {
  const navigate = useNavigate();
  return (
    <DashSection title="Scheduled publishing" hint="Upcoming timed go-lives and expiries.">
      {loading && <SkeletonRows rows={3} />}
      {d && d.scheduled.length === 0 && <EmptyRow>Nothing scheduled.</EmptyRow>}
      {d?.scheduled.map((sch) => (
        <button
          key={`${sch.documentId}:${sch.locale}:${sch.action}`}
          onClick={() => navigate(editPath(sch.documentId, sch.locale))}
          className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left text-sm transition-colors last:border-0 hover:bg-canvas"
        >
          <Icon.File width={16} height={16} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{sch.name}</span>
          <Badge tone={sch.action === "publish" ? "positive" : "critical"}>{sch.action === "publish" ? "goes live" : "expires"}</Badge>
          <span className="tnum shrink-0 text-xs text-muted">{scheduleTime(sch.at)}</span>
        </button>
      ))}
    </DashSection>
  );
}

/** Per-language coverage: the missing pages themselves, each a click away from the editor at that locale — where
 *  the "Translate from …" offer creates the AI-translated draft. */
function Translations({ data: d, loading }: DashSectionProps) {
  const navigate = useNavigate();
  const gaps = (d?.translation ?? []).filter((t) => t.missing > 0);
  return (
    <DashSection title="Translations" hint="Open a page to create its translation draft.">
      {loading && <SkeletonRows rows={2} />}
      {d && gaps.length === 0 && <EmptyRow>Every page exists in all languages.</EmptyRow>}
      {gaps.map((t) => (
        <div key={t.locale} className="border-b border-line last:border-0">
          <div className="flex items-center gap-3 bg-canvas/50 px-4 py-2 text-sm">
            <span className="font-mono text-xs text-muted">{t.locale}</span>
            <span className="min-w-0 flex-1 truncate font-medium text-fg">{t.displayName}</span>
            <span className="tnum text-xs text-muted">{t.missing} {t.missing === 1 ? "page" : "pages"} not translated</span>
          </div>
          {t.pages.map((p) => (
            <button
              key={p.documentId}
              onClick={() => navigate(editPath(p.documentId, t.locale))}
              className="flex w-full items-center gap-3 px-4 py-2 pl-9 text-left text-sm transition-colors hover:bg-canvas"
            >
              <Icon.File width={14} height={14} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-fg">{p.name}</span>
              <span className="text-xs text-accent">Translate →</span>
            </button>
          ))}
          {t.missing > t.pages.length && (
            <p className="px-4 py-1.5 pl-9 text-xs text-muted">+ {t.missing - t.pages.length} more</p>
          )}
        </div>
      ))}
    </DashSection>
  );
}

/** The unused blocks themselves: open one to place it on a page or trash it. */
function UnusedBlocks({ rows, total }: { rows: DashboardData["unusedBlocksList"]; total: number }) {
  const navigate = useNavigate();
  return (
    <div className="border-b border-line last:border-0">
      <div className="flex items-center gap-3 bg-canvas/50 px-4 py-2 text-sm">
        <span className="tnum text-base font-semibold text-fg">{total}</span>
        <span className="min-w-0 flex-1 truncate text-fg">{total === 1 ? "unused shared block" : "unused shared blocks"}</span>
        <span className="text-xs text-muted">not placed on any page</span>
      </div>
      {rows.map((b) => (
        <button
          key={b.documentId}
          onClick={() => navigate(`/edit/${b.documentId}`)}
          className="flex w-full items-center gap-3 px-4 py-2 pl-9 text-left text-sm transition-colors hover:bg-canvas"
        >
          <Icon.Block width={14} height={14} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-fg">{b.name}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{b.type}</code>
          <span className="text-xs text-accent">Review →</span>
        </button>
      ))}
      {total > rows.length && (
        <p className="px-4 py-1.5 pl-9 text-xs text-muted">+ {total - rows.length} more</p>
      )}
    </div>
  );
}

/** The empty types themselves: open one in the model editor, where an unused type can be deleted (or keep it and create its first content). */
function EmptyTypes({ rows, total }: { rows: DashboardData["emptyTypesList"]; total: number }) {
  const navigate = useNavigate();
  return (
    <div className="border-b border-line last:border-0">
      <div className="flex items-center gap-3 bg-canvas/50 px-4 py-2 text-sm">
        <span className="tnum text-base font-semibold text-fg">{total}</span>
        <span className="min-w-0 flex-1 truncate text-fg">{total === 1 ? "content type without content" : "content types without content"}</span>
        <span className="text-xs text-muted">create its first content, or delete it</span>
      </div>
      {rows.map((t) => (
        <button
          key={t.name}
          onClick={() => navigate(`/settings#model:${t.name}`)}
          className="flex w-full items-center gap-3 px-4 py-2 pl-9 text-left text-sm transition-colors hover:bg-canvas"
        >
          {t.kind === "block" ? <Icon.Block width={14} height={14} className="shrink-0 text-muted" /> : <Icon.File width={14} height={14} className="shrink-0 text-muted" />}
          <span className="min-w-0 flex-1 truncate text-fg">{t.displayName}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{t.name}</code>
          <span className="rounded bg-canvas px-1.5 py-0.5 text-[11px] text-muted">{t.kind}</span>
          <span className="text-xs text-accent">Open in model →</span>
        </button>
      ))}
      {total > rows.length && (
        <p className="px-4 py-1.5 pl-9 text-xs text-muted">+ {total - rows.length} more</p>
      )}
    </div>
  );
}

interface HousekeepingItem {
  label: string;
  count: number;
  to: string;
  alarm?: boolean;
}

// Unused blocks and empty types render as their own groups below (the items
// themselves, not a bare count) — only trash and webhooks stay simple rows.
function housekeepingItems(hk: DashboardData["housekeeping"]): HousekeepingItem[] {
  const items: HousekeepingItem[] = [{ label: hk.trash === 1 ? "item in trash" : "items in trash", count: hk.trash, to: "/trash" }];
  if (hk.failingWebhooks != null) {
    items.push({ label: hk.failingWebhooks === 1 ? "failing webhook" : "failing webhooks", count: hk.failingWebhooks, to: "/settings#webhooks", alarm: true });
  }
  return items;
}

/** Tidy-up signals: trash, orphans, alt-text gaps, dead webhooks. */
function Housekeeping({ data: d, loading }: DashSectionProps) {
  const navigate = useNavigate();
  if (!d) return <DashSection title="Housekeeping">{loading && <SkeletonRows rows={2} />}</DashSection>;
  const hk = d.housekeeping;
  const attention = housekeepingItems(hk).filter((i) => i.count > 0);
  const tidy = attention.length === 0 && d.imagesMissingAlt.length === 0 && hk.unusedBlocks === 0 && hk.emptyTypes === 0;
  return (
    <DashSection title="Housekeeping">
      {tidy && <EmptyRow>All tidy — nothing needs attention.</EmptyRow>}
      {d.imagesMissingAlt.length > 0 && <AltTextGaps images={d.imagesMissingAlt} total={hk.missingAlt} />}
      {hk.unusedBlocks > 0 && <UnusedBlocks rows={d.unusedBlocksList} total={hk.unusedBlocks} />}
      {hk.emptyTypes > 0 && <EmptyTypes rows={d.emptyTypesList} total={hk.emptyTypes} />}
      {attention.map((item) => (
        <button
          key={item.label}
          onClick={() => navigate(item.to)}
          className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left text-sm transition-colors last:border-0 hover:bg-canvas"
        >
          <span className={`tnum text-base font-semibold ${item.alarm ? "text-danger" : "text-fg"}`}>{item.count}</span>
          <span className="min-w-0 flex-1 truncate text-fg">{item.label}</span>
          <Icon.Chevron width={14} height={14} className="shrink-0 text-muted" />
        </button>
      ))}
    </DashSection>
  );
}

function RunningExperiments() {
  const navigate = useNavigate();
  const experiments = useQuery({ queryKey: ["experiments", "all"], queryFn: ({ signal }) => api.experiments({}, signal) });
  const experimentSettings = useQuery({ queryKey: ["experiment-settings"], queryFn: ({ signal }) => api.experimentSettings(signal) });
  // Running ones, plus agent-made ones waiting for a human to review and start.
  const liveExperiments = (experiments.data ?? []).filter((e) => e.status === "running" || (e.needsReview && e.status !== "ended"));
  const overdue = new Set(experimentSettings.data?.overdue ?? []);
  return (
    <DashSection title="Running experiments" hint="A/B tests live on the site, and agent-made ones waiting for review.">
      {experiments.isLoading && <SkeletonRows rows={2} />}
      {experiments.isSuccess && liveExperiments.length === 0 && <EmptyRow>No experiments running.</EmptyRow>}
      {liveExperiments.map((e) => (
        <button
          key={e.id}
          onClick={() => navigate(experimentLink(e))}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-3 text-left text-sm transition-colors last:border-0 hover:bg-canvas"
        >
          <Icon.File width={16} height={16} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-fg">{e.name}</span>
            <span className="text-muted"> · {e.pageName ?? e.documentId}</span>
          </span>
          {overdue.has(e.id) && <Badge tone="critical">running over {experimentSettings.data?.warnDays} days</Badge>}
          {e.needsReview && <Badge tone="caution">agent-made · needs review</Badge>}
          <Badge tone={e.status === "running" ? "primary" : "caution"}>{experimentBadge(e)}</Badge>
        </button>
      ))}
    </DashSection>
  );
}

export function DashboardView() {
  const { setCrumb } = useOutletContext<ShellOutlet>();
  useEffect(() => setCrumb(null), [setCrumb]);

  const tree = useQuery({ queryKey: ["tree", "root"], queryFn: ({ signal }) => api.tree(undefined, signal) });
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const locales = useQuery({ queryKey: ["locales"], queryFn: ({ signal }) => api.locales(signal) });
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: ({ signal }) => api.dashboard(signal) });

  const nodes = tree.data ?? [];
  const pages = nodes.filter((n) => n.kind === "page");
  const blocks = nodes.filter((n) => n.kind === "block");
  // Dateline for the masthead — a newspaper carries the date. Read once, on
  // mount: reading the clock during render is impure (react/purity).
  const [today] = useState(() => new Date().toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" }));

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-5xl animate-slide-up p-4 sm:p-8">
        <header className="mb-8 border-b border-line pb-6">
          <div className="eyebrow flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{today}</span>
            <span aria-hidden className="text-line">/</span>
            <span>The editor’s desk</span>
          </div>
          <h1 className="page-title mt-2">Newsroom dashboard</h1>
          <p className="mt-1.5 text-sm text-muted">Everything Paperboy is delivering, at a glance.</p>
        </header>

        <div className="mb-9 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <StatCard label="Top-level pages" value={pages.length} />
          <StatCard label="Shared blocks" value={blocks.length} />
          <StatCard label="Content types" value={types.data?.length ?? 0} />
          <StatCard label="Languages" value={locales.data?.length ?? 0} />
        </div>

        <div className="mb-8 grid gap-8 lg:grid-cols-2">
          <InProgress data={dash.data} loading={dash.isLoading} />
          <Scheduled data={dash.data} loading={dash.isLoading} />
        </div>

        <div className="grid gap-8 lg:grid-cols-2">
          <Translations data={dash.data} loading={dash.isLoading} />
          <Housekeeping data={dash.data} loading={dash.isLoading} />
        </div>

        <div className="mt-8">
          <RunningExperiments />
        </div>
      </div>
    </div>
  );
}

/** Form submissions and Trash: everyday site work, so they live in the main nav, not Settings. */
function SitePage({ title, children }: { title: string; children: React.ReactNode }) {
  const { setCrumb } = useOutletContext<ShellOutlet>();
  useEffect(() => setCrumb(null), [setCrumb]);
  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-4xl animate-slide-up p-4 sm:p-8">
        <header className="mb-6 border-b border-line pb-4">
          <div className="eyebrow">Site</div>
          <h1 className="section-title mt-1.5">{title}</h1>
        </header>
        {children}
      </div>
    </div>
  );
}

export const SubmissionsView = () => <SitePage title="Form submissions"><FormSubmissionsPanel /></SitePage>;
export const TrashView = () => <SitePage title="Trash"><TrashPanel /></SitePage>;

interface SettingsTab {
  key: string;
  label: string;
  group: "Site" | "Content model" | "Instance" | "You";
  show: boolean;
  render: () => React.ReactNode;
}

/** The tab the URL hash names, without its ":" suffix. */
function hashTabKey(): string {
  const key = window.location.hash.slice(1).replace(/:.*/, "");
  // #mcp (the old tokens tab) lands on Agent access.
  return key === "mcp" ? "agents" : key;
}

export function SettingsView() {
  const { setCrumb } = useOutletContext<ShellOutlet>();
  useEffect(() => setCrumb(null), [setCrumb]);
  const { user } = useUser();
  const has = (p: Permission) => user.permissions.includes(p);
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites() });
  const activeSiteName = sites.data?.sites.find((x) => x.id === sites.data?.activeSiteId)?.name;
  // A one-site Admin's users and audit log are this site's, so they sit under Site.
  const adminScope = has("user.manage") ? "Instance" : "Site";

  const allTabs: SettingsTab[] = [
    // Grouped by what a tab applies to: the active site, what every site shares, the instance, or you.
    { key: "site", label: "General", group: "Site", show: has("site.manage"), render: () => <SiteGeneralPanel /> },
    { key: "redirects", label: "Redirects", group: "Site", show: true, render: () => <RedirectsPanel /> },
    { key: "experiments", label: "Experiments", group: "Site", show: true, render: () => <ExperimentsPanel /> },
    { key: "keys", label: "Delivery keys", group: "Site", show: has("deliverykey.manage"), render: () => <DeliveryKeysPanel /> },
    { key: "webhooks", label: "Webhooks", group: "Site", show: has("webhook.manage"), render: () => <WebhooksPanel /> },
    { key: "model", label: "Content types", group: "Content model", show: true, render: () => <ContentTypesPanel /> },
    { key: "templates", label: "Type templates", group: "Content model", show: has("contenttype.manage"), render: () => <TypeTemplatesPanel /> },
    { key: "languages", label: "Languages", group: "Content model", show: true, render: () => <LanguagesPanel /> },
    { key: "sites", label: "Sites", group: "Instance", show: has("user.manage"), render: () => <SitesPanel /> },
    { key: "users", label: "Users & roles", group: adminScope, show: has("siteuser.manage"), render: () => <UsersPanel /> },
    // MCP tokens are an admin instrument; everyone else connects agents with OAuth (You → Connected apps).
    {
      key: "agents",
      label: "Agent access",
      group: "Instance",
      show: has("user.manage"),
      render: () => (<><McpTokensPanel /><McpConnectionsPanel everyone /><AgentReviewPanel /></>),
    },
    { key: "ai", label: "AI provider", group: "Instance", show: has("user.manage"), render: () => <AiPanel /> },
    { key: "email", label: "Email", group: "Instance", show: has("user.manage"), render: () => <MailPanel /> },
    { key: "stock", label: "Stock images", group: "Instance", show: has("user.manage"), render: () => <StockImagesPanel /> },
    { key: "audit", label: "Audit log", group: adminScope, show: has("audit.read"), render: () => <AuditPanel /> },
    { key: "account", label: "Sign-in & security", group: "You", show: true, render: () => (<><TwoFactorPanel /><PasswordPanel /></>) },
    { key: "connections", label: "Connected apps", group: "You", show: true, render: () => <McpConnectionsPanel /> },
  ];
  const tabs = allTabs.filter((t) => t.show);

  // Deep-link a tab via the URL hash (e.g. /settings#site from the site
  // switcher). A suffix after ":" addresses something INSIDE the tab — e.g.
  // #model:BlogPost from the dashboard opens that type's editor (the panel
  // itself consumes the suffix).
  const hashTab = hashTabKey();
  // One home for "does the hash name a tab this user can see" — active and the
  // mobile drill below must agree on it or a deep-link opens the wrong screen.
  const hashIsTab = tabs.some((t) => t.key === hashTab);
  // Content types is the landing tab (every role sees it), not whatever is listed first.
  const [active, setActive] = useState(hashIsTab ? hashTab : "model");
  const current = tabs.find((t) => t.key === active) ?? tabs[0];
  const groups: SettingsTab["group"][] = ["Site", "Content model", "Instance", "You"];

  // Phones drill instead of splitting: the w-56 rail beside a panel left ~165px
  // of content on a 390px screen. List ⇄ panel, one at a time. A hash deep-link
  // lands on the panel directly, with Back available — deep-links arrive as
  // fresh mounts (dashboard navigate(), the site switcher's full page load),
  // or as a same-document fragment change, which the hashchange listener below follows.
  const isMobile = useIsMobile();
  const [mobilePanel, setMobilePanel] = useState(hashIsTab);
  const tabKeys = tabs.map((t) => t.key).join(",");
  useEffect(() => {
    const onHash = () => {
      const key = hashTabKey();
      if (tabKeys.split(",").includes(key)) {
        setActive(key);
        setMobilePanel(true);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [tabKeys]);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const panelHeadingRef = useRef<HTMLHeadingElement>(null);
  const prevPanelRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!isMobile) {
      prevPanelRef.current = mobilePanel;
      return;
    }
    const prev = prevPanelRef.current;
    prevPanelRef.current = mobilePanel;
    // Don't shift focus on initial list mount; only focus on deep links or view transitions.
    if (prev === null) {
      if (mobilePanel) panelHeadingRef.current?.focus();
      return;
    }
    if (prev !== mobilePanel) {
      (mobilePanel ? panelHeadingRef : listHeadingRef).current?.focus();
    }
  }, [isMobile, mobilePanel]);

  return (
    <div className="h-full overflow-hidden">
      <div className="flex h-full">
        {/* Left section nav — on phones it IS the screen until a section is picked. */}
        {(!isMobile || !mobilePanel) && (
          <nav
            aria-label="Settings sections"
            className={`shrink-0 overflow-auto border-line bg-panel p-3 ${isMobile ? "w-full" : "w-56 border-r"}`}
          >
            <h1 ref={listHeadingRef} tabIndex={-1} className="masthead mb-3 px-2 text-xl text-fg">Settings</h1>
            {groups.map((g) => {
              const items = tabs.filter((t) => t.group === g);
              if (!items.length) return null;
              return (
                <div key={g} className="mb-3">
                  <div className="px-2 pb-1 group-label">{g === "Site" && activeSiteName ? `Site · ${activeSiteName}` : g}</div>
                  {items.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => {
                        setActive(t.key);
                        setMobilePanel(true);
                      }}
                      aria-current={active === t.key}
                      className={`mb-0.5 flex w-full items-center rounded-(--radius) px-2 text-left text-sm transition-colors ${
                        isMobile ? "py-2.5" : "py-1.5"
                      } ${active === t.key ? "bg-accent/15 font-medium text-accent-700" : "text-fg hover:bg-line/50"}`}
                    >
                      {t.label}
                      {isMobile && <Icon.Chevron width={14} height={14} className="ml-auto shrink-0 text-muted" />}
                    </button>
                  ))}
                </div>
              );
            })}
          </nav>
        )}

        {/* Active section */}
        {(!isMobile || mobilePanel) && (
          <section className="min-w-0 flex-1 overflow-auto">
            <div className="mx-auto max-w-4xl animate-slide-up p-4 sm:p-8">
              {isMobile && (
                <button
                  type="button"
                  aria-label="Back to settings"
                  onClick={() => setMobilePanel(false)}
                  // py-2: the most-tapped control on the phone screen must not
                  // be its smallest target (bare text-sm is ~20px).
                  className="-ml-1 mb-2 flex items-center gap-1.5 rounded-(--radius) px-1 py-2 text-sm font-medium text-accent-700"
                >
                  <Icon.Chevron width={14} height={14} className="rotate-180" />
                  Settings
                </button>
              )}
              <header className="mb-6 border-b border-line pb-4">
                <div className="eyebrow">Settings</div>
                <h2 ref={panelHeadingRef} tabIndex={-1} className="section-title mt-1.5">{current?.label}</h2>
              </header>
              {current?.render()}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
