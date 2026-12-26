import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { Group, Panel, useDefaultLayout } from "react-resizable-panels";
import { useNavigate, useOutletContext, useParams, useSearchParams } from "react-router-dom";
import { api } from "../../lib/api.js";
import { editPath } from "../../lib/edit-path.js";
import { Icon } from "../../lib/icons.js";
import { useIsMobile } from "../../lib/useMediaQuery.js";
import { useUser } from "../../lib/user.js";
import { AssetPane } from "../AssetPane.js";
import { Editor } from "../Editor.js";
import type { ShellOutlet } from "../Shell.js";
import { Tree } from "../Tree.js";
import { ResizeHandle } from "../ui/resize.js";
import { AutoHideRail, PinButton, usePinned } from "../ui/SidePane.js";

export function EditView() {
  const { setCrumb } = useOutletContext<ShellOutlet>();
  const { documentId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useUser();
  const isMobile = useIsMobile();

  const locales = useQuery({ queryKey: ["locales"], queryFn: ({ signal }) => api.locales(signal) });
  const locale = params.get("lang") ?? locales.data?.find((l) => l.isDefault)?.code ?? "en";
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  const canCreate = user.permissions.includes("content.create");
  const canDelete = user.permissions.includes("content.delete");

  // Why: Only the first entry may redirect, or landing on /edit after a create or trash would bounce to the start page.
  const initialEntry = useRef(true);
  useEffect(() => {
    if (documentId) {
      initialEntry.current = false;
      return;
    }
    const startId = site.data?.startPageId;
    if (!initialEntry.current || isMobile || !startId) return;
    initialEntry.current = false;
    void navigate(editPath(startId, locale), { replace: true });
  }, [documentId, isMobile, site.data?.startPageId, locale, navigate]);

  const setLocale = useCallback(
    (l: string) => {
      if (documentId) void navigate(editPath(documentId, l));
    },
    [documentId, navigate],
  );

  const [treePinned, toggleTree] = usePinned("pb-pin-tree", true);
  // Why: The pane is the drag source for blocks and media, and as a hover rail its contents cannot be dragged into a content area.
  const [assetsPinned, toggleAssets] = usePinned("pb-pin-assets", true);

  const select = (id: string) => navigate(editPath(id, locale));

  const tree = (
    <Tree
      selectedId={documentId ?? null}
      onSelect={select}
      canCreate={canCreate}
      canDelete={canDelete}
      types={types.data ?? []}
      locale={locale}
      headerActions={<PinButton pinned={treePinned} onToggle={toggleTree} />}
    />
  );
  const assets = (
    <AssetPane
      blockTypes={(types.data ?? []).filter((t) => t.kind === "block")}
      locale={locale}
      selectedId={documentId ?? null}
      onSelect={select}
      canCreate={canCreate}
      headerActions={<PinButton pinned={assetsPinned} onToggle={toggleAssets} />}
    />
  );

  const editor = documentId ? (
    <Editor
      key={documentId + locale}
      documentId={documentId}
      locale={locale}
      setLocale={setLocale}
      locales={locales.data ?? []}
      types={types.data ?? []}
      user={user}
      onName={setCrumb}
      mobile={isMobile}
      widePreview={!isMobile && !assetsPinned}
    />
  ) : null;

  if (isMobile) {
    return <MobileWorkspace tree={tree} editor={editor} onBack={() => void navigate("/edit")} />;
  }

  return (
    <Workspace
      tree={tree}
      assets={assets}
      treePinned={treePinned}
      assetsPinned={assetsPinned}
      toggleTree={toggleTree}
      toggleAssets={toggleAssets}
    >
      {editor ?? <NoDocument opening={site.isLoading || Boolean(site.data?.startPageId)} onClearCrumb={() => setCrumb(null)} />}
    </Workspace>
  );
}

function Workspace({ tree, assets, treePinned, assetsPinned, toggleTree, toggleAssets, children }: {
  tree: React.ReactNode;
  assets: React.ReactNode;
  treePinned: boolean;
  assetsPinned: boolean;
  toggleTree: () => void;
  toggleAssets: () => void;
  children: React.ReactNode;
}) {
  const workspaceLayout = useDefaultLayout({ id: `paperboy-workspace-${treePinned ? "t" : "x"}${assetsPinned ? "a" : "x"}` });

  return (
    <div className="relative flex h-full overflow-hidden">
      {!treePinned && (
        <AutoHideRail side="left" label="Content" onPin={toggleTree}>
          <div className="flex h-full flex-col border-r border-line bg-panel">{tree}</div>
        </AutoHideRail>
      )}
      <Group
        key={`wg-${treePinned ? "t" : ""}-${assetsPinned ? "a" : ""}`}
        defaultLayout={workspaceLayout.defaultLayout}
        onLayoutChanged={workspaceLayout.onLayoutChanged}
        orientation="horizontal"
        className="min-w-0 flex-1"
      >
        {treePinned && (
          <>
            <Panel id="tree" defaultSize="17" minSize="12" collapsible collapsedSize={0} className="flex flex-col border-r border-line bg-panel">
              {tree}
            </Panel>
            <ResizeHandle />
          </>
        )}
        <Panel id="editor" minSize="30" className="min-w-0">
          {children}
        </Panel>
        {assetsPinned && (
          <>
            <ResizeHandle />
            <Panel id="assets" defaultSize="15" minSize="12" collapsible collapsedSize={0} className="min-w-0">
              {assets}
            </Panel>
          </>
        )}
      </Group>
      {!assetsPinned && (
        <AutoHideRail side="right" label="Assets" onPin={toggleAssets}>
          <div className="flex h-full flex-col border-l border-line bg-panel">{assets}</div>
        </AutoHideRail>
      )}
    </div>
  );
}

function MobileWorkspace({ tree, editor, onBack }: { tree: React.ReactNode; editor: React.ReactNode; onBack: () => void }) {
  if (!editor) return <div className="flex h-full flex-col bg-panel">{tree}</div>;
  return (
    <div className="flex h-full flex-col">
      <button
        onClick={onBack}
        className="flex shrink-0 items-center gap-1.5 border-b border-line bg-panel px-3 py-2.5 text-sm font-medium text-accent-700"
      >
        <Icon.ChevronDown width={16} height={16} className="rotate-90" />
        All pages
      </button>
      <div className="min-h-0 flex-1">
        {editor}
      </div>
    </div>
  );
}

function NoDocument({ opening, onClearCrumb }: { opening: boolean; onClearCrumb: () => void }) {
  if (opening) return <div className="grid h-full place-items-center text-muted">Loading…</div>;
  return <Welcome onClearCrumb={onClearCrumb} />;
}

function Welcome({ onClearCrumb }: { onClearCrumb: () => void }) {
  useEffect(() => {
    onClearCrumb();
  }, [onClearCrumb]);
  return (
    <div className="grid h-full place-items-center p-10 text-center">
      <div className="max-w-md animate-slide-up">
        <div className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl bg-accent/10 text-accent">
          <Icon.Edit width={28} height={28} />
        </div>
        <h2 className="masthead text-2xl text-fg">Edit the front page</h2>
        <p className="mt-2 text-sm text-muted">
          Choose a story from the tree, or press <kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-xs">⌘K</kbd> to
          search and jump anywhere. Compose with blocks, translate, preview, publish.
        </p>
      </div>
    </div>
  );
}
