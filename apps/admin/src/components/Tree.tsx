import {
  DndContext,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import * as Ctx from "@radix-ui/react-context-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ContentTypeDef, TreeNode } from "@paperboy/shared";
import { DRAG_MIME } from "@paperboycms/preview/protocol";
import { api } from "../lib/api.js";
import { Icon } from "../lib/icons.js";
import { localeIndicator, type LocaleIndicator } from "../lib/locale-indicator.js";
import { isString, parseJson } from "../lib/narrow.js";
import { TypeIcon, useTypeIconName } from "../lib/typeIcons.js";
import { useConfirm } from "./ui/confirm.js";
import { Dialog, DialogContent } from "./ui/dialog.js";
import { Skeleton } from "./ui/skeleton.js";
import { useToast } from "./ui/toast.js";
import { TypePicker } from "./TypePicker.js";

const EXPAND_KEY = "paperboy-tree-expanded";
const ONLY_LOCALE_KEY = "paperboy-tree-only-locale";

type DropMode = "before" | "after" | "inside";
interface TreeDnd {
  registry: Map<string, { parentId: string | null }>;
  activeId: string | null;
  over: { id: string; mode: DropMode } | null;
  dragEnabled: boolean;
}
const TreeDndContext = createContext<TreeDnd | null>(null);

const NEST_THRESHOLD_PX = 36;

function dropFromEvent(e: DragEndEvent | DragOverEvent): { id: string; mode: DropMode } | null {
  const over = e.over;
  const activeRect = e.active.rect.current.translated;
  if (!over || !activeRect || String(over.id) === String(e.active.id)) return null;
  // Why: With the keyboard sensor the active rect lands exactly on the target row, so only the arrow key tells which side is meant.
  if (e.activatorEvent instanceof KeyboardEvent) {
    return { id: String(over.id), mode: e.delta.y < 0 ? "before" : "after" };
  }
  const center = activeRect.top + activeRect.height / 2;
  const ratio = (center - over.rect.top) / over.rect.height;
  if (e.delta.x > NEST_THRESHOLD_PX && ratio > 0.25 && ratio < 0.75) {
    return { id: String(over.id), mode: "inside" };
  }
  return { id: String(over.id), mode: ratio < 0.5 ? "before" : "after" };
}

interface TreeProps {
  selectedId: string | null;
  onSelect: (id: string) => void;
  canCreate: boolean;
  canDelete: boolean;
  types: ContentTypeDef[];
  locale: string;
  headerActions?: React.ReactNode;
}

export function Tree({ selectedId, onSelect, canCreate, canDelete, types, locale, headerActions }: TreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const saved = parseJson(localStorage.getItem(EXPAND_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter(isString) : []);
    } catch {
      return new Set();
    }
  });
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null);
  const [moving, setMoving] = useState<{ documentId: string; name: string } | null>(null);
  const [sorting, setSorting] = useState<{ documentId: string; name: string; childSort: string } | null>(null);
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  const locales = useQuery({ queryKey: ["locales"], queryFn: ({ signal }) => api.locales(signal) });
  const localeOrder = (locales.data ?? [])
    .slice()
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map((l) => l.code);

  const [onlyCurrentLocale, setOnlyCurrentLocale] = useState<boolean>(
    () => localStorage.getItem(ONLY_LOCALE_KEY) === "1",
  );
  const updateOnlyLocale = (v: boolean) => {
    setOnlyCurrentLocale(v);
    localStorage.setItem(ONLY_LOCALE_KEY, v ? "1" : "0");
  };

  const toggle = (id: string) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    try {
      localStorage.setItem(EXPAND_KEY, JSON.stringify([...next]));
    } catch {
      // Why: Storage can be blocked, and then the expanded rows are just not remembered.
    }
    setExpanded(next);
  };

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const idx = items.findIndex((el) => el === document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[Math.min(idx + 1, items.length - 1)]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[Math.max(idx - 1, 0)]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
  }

  const qc = useQueryClient();
  const toast = useToast();
  const [registry] = useState<Map<string, { parentId: string | null }>>(() => new Map());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; mode: DropMode } | null>(null);
  const dragEnabled = !filter;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const move = useMutation({
    mutationFn: (v: { id: string; parentId: string | null; beforeId?: string | null; afterId?: string | null }) =>
      api.move(v.id, { parentId: v.parentId, beforeId: v.beforeId ?? null, afterId: v.afterId ?? null }),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["pages"] });
      void qc.invalidateQueries({ queryKey: ["content", v.id] });
    },
    onError: (e) => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      toast.error("Couldn’t move", (e).message);
    },
  });

  function onDragEnd(e: DragEndEvent) {
    const id = String(e.active.id);
    const drop = dropFromEvent(e);
    setActiveId(null);
    setOver(null);
    if (!drop || drop.id === id) return;
    const target = registry.get(drop.id);
    if (!target) return;
    if (drop.mode === "inside") {
      move.mutate({ id, parentId: drop.id });
      if (!expanded.has(drop.id)) toggle(drop.id);
    } else if (drop.mode === "before") {
      move.mutate({ id, parentId: target.parentId, beforeId: drop.id });
    } else {
      move.mutate({ id, parentId: target.parentId, afterId: drop.id });
    }
  }

  const dnd: TreeDnd = { registry, activeId, over, dragEnabled };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5">
        <h2 className="pane-title">Content</h2>
        <div className="flex items-center gap-1">
          {canCreate && (
            <button className="btn-subtle px-2 py-1 text-xs" onClick={() => setCreating({ parentId: null })} aria-label="Create new content">
              <Icon.Plus width={14} height={14} /> New
            </button>
          )}
          {headerActions}
        </div>
      </div>
      <div className="px-3 py-2">
        <div className="relative">
          <Icon.Search width={14} height={14} className="pointer-events-none absolute left-2.5 top-2 text-muted" />
          <input
            className="field-input pl-8 text-[13px]"
            placeholder="Filter…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter content tree"
          />
        </div>
        {localeOrder.length > 1 && (
          <label
            className="mt-2 flex cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted"
            title="Hide content that isn’t translated to the current language"
          >
            <input
              type="checkbox"
              className="h-3 w-3 accent-accent"
              aria-label="Only current locale"
              checked={onlyCurrentLocale}
              onChange={(e) => updateOnlyLocale(e.target.checked)}
            />
            Only ‘{locale}’
          </label>
        )}
      </div>

      <TreeDndContext.Provider value={dnd}>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          // Why: Re-measuring during a drag can loop with rendering and hang the tab.
          measuring={{ droppable: { strategy: MeasuringStrategy.BeforeDragging } }}
          onDragStart={(e: DragStartEvent) => setActiveId(String(e.active.id))}
          onDragOver={(e: DragOverEvent) => {
            const d = dropFromEvent(e);
            const next = d && d.id !== String(e.active.id) ? d : null;
            setOver((prev) => (prev?.id === next?.id && prev?.mode === next?.mode ? prev : next));
          }}
          onDragEnd={onDragEnd}
          onDragCancel={() => { setActiveId(null); setOver(null); }}
          accessibility={{ container: typeof document !== "undefined" ? document.body : undefined }}
        >
          <div role="tree" tabIndex={0} aria-label="Content tree" className="min-h-0 flex-1 overflow-auto px-1.5 pb-3" onKeyDown={onKeyDown}>
            <Level
              parentId={null}
              depth={0}
              ancestors={EMPTY_ANCESTORS}
              startPageId={site.data?.startPageId ?? null}
              expanded={expanded}
              toggle={toggle}
              selectedId={selectedId}
              onSelect={onSelect}
              filter={filter.toLowerCase()}
              locale={locale}
              localeOrder={localeOrder}
              onlyCurrentLocale={onlyCurrentLocale}
              canCreate={canCreate}
              canDelete={canDelete}
              onNewChild={(parentId) => setCreating({ parentId })}
              onMove={(documentId, name) => setMoving({ documentId, name })}
              onSortChildren={(documentId, name, childSort) => setSorting({ documentId, name, childSort })}
              parentChildSort="manual"
            />
          </div>
        </DndContext>
      </TreeDndContext.Provider>

      {creating && (
        <CreateDialog
          parentId={creating.parentId}
          types={types.filter((t) => t.kind === "page")}
          locale={locale}
          onClose={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            onSelect(id);
          }}
        />
      )}

      {moving && <MoveDialog node={moving} onClose={() => setMoving(null)} />}

      {sorting && <SortChildrenDialog node={sorting} onClose={() => setSorting(null)} />}
    </div>
  );
}

interface LevelProps {
  parentId: string | null;
  depth: number;
  expanded: Set<string>;
  toggle: (id: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  filter: string;
  locale: string;
  localeOrder: string[];
  onlyCurrentLocale: boolean;
  canCreate: boolean;
  canDelete: boolean;
  onNewChild: (parentId: string) => void;
  onMove: (documentId: string, name: string) => void;
  onSortChildren: (documentId: string, name: string, childSort: string) => void;
  parentChildSort: string;
  startPageId: string | null;
  ancestors: Set<string>;
}

const MAX_TREE_DEPTH = 50;
const EMPTY_ANCESTORS: Set<string> = new Set();

function emptyTreeText({ filter, onlyCurrentLocale, locale }: LevelProps): string {
  if (filter) return "No matches.";
  return onlyCurrentLocale ? `No content in ‘${locale}’.` : "No content yet.";
}

function Level(props: LevelProps) {
  const { parentId, depth, filter } = props;
  const parentKey = parentId ?? "root";
  const q = useQuery({
    queryKey: ["tree", parentKey],
    queryFn: ({ signal }) => api.tree(parentId ?? undefined, signal),
    refetchOnWindowFocus: true,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });

  if (q.isLoading) {
    return (
      <div className="space-y-1 px-2 py-1" aria-busy>
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-7" />)}
      </div>
    );
  }
  if (q.isError) return <p className="px-2 text-xs text-danger">Failed to load</p>;

  const all = q.data ?? [];
  // Why: A stale or cyclic cache entry could make a page its own ancestor and recurse the render until the tab freezes.
  const inScope = all.filter((n) => !props.ancestors.has(n.documentId));
  const byText = filter ? inScope.filter((n) => n.name.toLowerCase().includes(filter)) : inScope;
  const nodes = props.onlyCurrentLocale ? byText.filter((n) => props.locale in n.locales) : byText;
  if (nodes.length === 0 && depth === 0) {
    return (
      <div className="px-3 py-8 text-center">
        <p className="text-sm text-muted">{emptyTreeText(props)}</p>
      </div>
    );
  }

  return (
    <SortableContext items={nodes.map((n) => n.documentId)} strategy={verticalListSortingStrategy}>
      <ul role="group" className="m-0 list-none p-0">
        {/* Why: The spread must come first, or a node leaked through the parent's props makes every descendant render as its ancestor. */}
        {nodes.map((node) => (
          <Row key={node.documentId} {...props} node={node} />
        ))}
      </ul>
    </SortableContext>
  );
}

function useRowMutations({ node, locale, onSelect }: { node: TreeNode; locale: string; onSelect: (id: string) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const duplicate = useMutation({
    mutationFn: () => api.duplicate(node.documentId, locale),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      toast.success("Duplicated", `Created “${created.name}”.`);
      onSelect(created.documentId);
    },
    onError: (e) => toast.error("Couldn’t duplicate", (e).message),
  });
  const trash = useMutation({
    mutationFn: () => api.trash(node.documentId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["trash"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Moved to trash", "Restore it from Trash in the side bar.");
    },
    onError: (e) => toast.error("Couldn’t delete", (e).message),
  });
  const deleteVariant = useMutation({
    mutationFn: () => api.deleteVariant(node.documentId, locale),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      void qc.invalidateQueries({ queryKey: ["content", node.documentId] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(`Deleted ${locale.toUpperCase()} version`, `“${node.name}” keeps its other languages.`);
    },
    onError: (e) => toast.error("Couldn’t delete version", (e).message),
  });
  const setStart = useMutation({
    mutationFn: (id: string | null) => api.setStartPage(id),
    onSuccess: (_r, id) => {
      void qc.invalidateQueries({ queryKey: ["site"] });
      toast.success(id ? "Start page set" : "Start page cleared", id ? `“${node.name}” is now served at /` : undefined);
    },
    onError: (e) => toast.error("Couldn’t set start page", (e).message),
  });
  return { duplicate, trash, deleteVariant, setStart };
}

function dropModeOver(dnd: TreeDnd | null, documentId: string): DropMode | null {
  if (dnd?.over?.id !== documentId) return null;
  return dnd.over.mode === "inside" && dnd.activeId === documentId ? null : dnd.over.mode;
}

function DropLine({ mode, indent }: { mode: DropMode | null; indent: number }) {
  if (mode !== "before" && mode !== "after") return null;
  return <div className={`pointer-events-none absolute ${mode === "before" ? "top-0" : "bottom-0"} z-10 h-0.5 rounded-full bg-accent`} style={{ left: indent, right: 4 }} aria-hidden />;
}

function rowTone(isNestTarget: boolean, isSelected: boolean): string {
  if (isNestTarget) return "bg-accent/15 ring-2 ring-inset ring-accent";
  return isSelected ? "bg-line font-medium text-fg" : "text-fg hover:bg-line/50";
}

function statusLabelOf(loc: TreeNode["locales"][string] | undefined): string {
  if (loc?.status !== "published") return "Draft";
  return loc.hasUnpublishedChanges ? "Published · unpublished changes" : "Published";
}

function RowMarker({ node, locale, ind, dragEnabled }: { node: TreeNode; locale: string; ind: LocaleIndicator; dragEnabled: boolean }) {
  if (!ind.translated) {
    return (
      <span
        className={`${dragEnabled ? "" : "ml-auto"} shrink-0 rounded bg-line/60 px-1 text-[10px] font-medium uppercase leading-tight text-muted`}
        title={`Not translated to ‘${locale}’ — exists in ${ind.availableCodes.join(", ") || "no language"}`}
      >
        {ind.fallbackCode ?? "—"}
      </span>
    );
  }
  const loc = node.locales[locale];
  const statusLabel = statusLabelOf(loc);
  if (loc?.status === "published" && !loc.hasUnpublishedChanges) return <span className="sr-only">{statusLabel}</span>;
  return (
    <span
      role="img"
      aria-label={statusLabel}
      title={statusLabel}
      className={`${dragEnabled ? "" : "ml-auto"} h-2 w-2 shrink-0 rounded-full bg-draft`}
    />
  );
}

function RowMenuItems({ node, locale, translated, isStartPage, canCreate, canDelete, onSelect, onNewChild, onMove, onSortChildren, onDuplicate, onSetStart, onDeleteVariant, onTrash }: LevelProps & {
  node: TreeNode;
  translated: boolean;
  isStartPage: boolean;
  onDuplicate: () => void;
  onSetStart: (id: string | null) => void;
  onDeleteVariant: () => void;
  onTrash: () => void;
}) {
  const toast = useToast();
  const isPage = node.kind === "page";
  return (
    <>
      <CtxItem onSelect={() => onSelect(node.documentId)}>Open</CtxItem>
      {canCreate && isPage && <CtxItem onSelect={() => onNewChild(node.documentId)}>New child page</CtxItem>}
      {canCreate && isPage && <CtxItem onSelect={() => onMove(node.documentId, node.name)}>Move to…</CtxItem>}
      {canCreate && isPage && node.hasChildren && (
        <CtxItem onSelect={() => onSortChildren(node.documentId, node.name, node.childSort)}>Sort children…</CtxItem>
      )}
      {canCreate && <CtxItem onSelect={onDuplicate}>Duplicate</CtxItem>}
      {canDelete && isPage && !isStartPage && <CtxItem onSelect={() => onSetStart(node.documentId)}>Set as start page</CtxItem>}
      {canDelete && isPage && isStartPage && <CtxItem onSelect={() => onSetStart(null)}>Unset start page</CtxItem>}
      <CtxItem
        onSelect={() => {
          void navigator.clipboard?.writeText(node.documentId).then(
            () => toast.success("Copied document ID"),
            () => toast.error("Couldn’t copy the document ID"),
          );
        }}
      >
        Copy document ID
      </CtxItem>
      {canDelete && translated && Object.keys(node.locales).length > 1 && (
        <CtxItem destructive onSelect={onDeleteVariant}>Delete {locale.toUpperCase()} version</CtxItem>
      )}
      {canDelete && (
        <CtxItem
          destructive
          onSelect={onTrash}
        >
          Move to trash
        </CtxItem>
      )}
    </>
  );
}

function DeleteVariantDialog({ name, locale, pending, onConfirm, onClose }: { name: string; locale: string; pending: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Delete ${locale.toUpperCase()} version?`}
        description={`This permanently removes the ${locale.toUpperCase()} version of “${name}”. Its other languages are kept. This cannot be undone (it is not recoverable from Trash).`}
        size="md"
      >
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn-danger"
            disabled={pending}
            onClick={onConfirm}
          >
            {pending ? "Deleting…" : `Delete ${locale.toUpperCase()} version`}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Row(props: LevelProps & { node: TreeNode }) {
  const { node, depth, expanded, toggle, selectedId, onSelect, locale } = props;
  const dnd = useContext(TreeDndContext);
  const ruleSorted = props.parentChildSort !== "manual";
  const dragEnabled = (dnd?.dragEnabled ?? false) && !ruleSorted;

  useEffect(() => {
    const reg = dnd?.registry;
    if (!reg) return;
    reg.set(node.documentId, { parentId: node.parentId });
    return () => { reg.delete(node.documentId); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.documentId, node.parentId]);

  const dropMode = dropModeOver(dnd, node.documentId);
  const indent = depth * 14 + 4;
  const { duplicate, trash, deleteVariant, setStart } = useRowMutations({ node, locale, onSelect });
  const [confirmDelVariant, setConfirmDelVariant] = useState(false);
  const confirm = useConfirm();
  const isStartPage = props.startPageId === node.documentId;
  const isOpen = expanded.has(node.documentId);
  const isSelected = selectedId === node.documentId;
  const iconName = useTypeIconName(node.type);
  const ind = localeIndicator(node.locales, locale, props.localeOrder);

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: node.documentId, disabled: !dragEnabled });
  const style = { transform: CSS.Transform.toString(transform), transition };

  function onRowKey(e: React.KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(node.documentId); }
    else if (e.key === "ArrowRight" && node.hasChildren && !isOpen) { e.preventDefault(); toggle(node.documentId); }
    else if (e.key === "ArrowLeft" && isOpen) { e.preventDefault(); toggle(node.documentId); }
  }

  return (
    <li ref={setNodeRef} style={style} role="none" className={isDragging ? "opacity-60" : ""}>
      {/* Why: Drop indicators in the flow change row heights, so dnd-kit re-measures in a loop that can hang the tab. */}
      <div className="relative">
        <DropLine mode={dropMode} indent={indent} />
      <Ctx.Root>
        <Ctx.Trigger asChild>
          <div
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={node.hasChildren ? isOpen : undefined}
            data-nest-target={dropMode === "inside" ? "true" : undefined}
            tabIndex={isSelected ? 0 : -1}
            onKeyDown={onRowKey}
            onClick={() => onSelect(node.documentId)}
            // Why: A native drag starting on the grip is suppressed, or it fights dnd-kit over the same gesture.
            draggable={node.kind === "page"}
            onDragStart={(e) => {
              if (e.target instanceof Element && e.target.closest('[aria-label^="Drag to reorder"]')) {
                e.preventDefault();
                return;
              }
              e.dataTransfer.setData(
                DRAG_MIME,
                JSON.stringify({ kind: "page", documentId: node.documentId, blockType: node.type, name: node.name }),
              );
              e.dataTransfer.effectAllowed = "copy";
            }}
            className={`group flex cursor-pointer items-center gap-1 rounded-(--radius) py-1.5 pr-1.5 text-sm transition-colors ${
              rowTone(dropMode === "inside", isSelected)
            }`}
            style={{ paddingLeft: indent }}
            title={`${node.name} · ${node.type}`}
          >
            {node.hasChildren ? (
              <button
                tabIndex={-1}
                aria-label={isOpen ? "Collapse" : "Expand"}
                onClick={(e) => { e.stopPropagation(); toggle(node.documentId); }}
                className="grid h-4 w-4 shrink-0 place-items-center text-muted"
              >
                <Icon.Chevron width={12} height={12} className={isOpen ? "rotate-90 transition-transform" : "transition-transform"} />
              </button>
            ) : (
              <span className="h-4 w-4 shrink-0" aria-hidden />
            )}
            <TypeIcon name={iconName} fallback={node.kind === "block" ? "blocks" : "file"} width={15} height={15} className="shrink-0 text-muted" />
            <span className={`truncate ${ind.translated ? "" : "italic text-muted"}`}>{node.name}</span>
            {isStartPage && (
              <span className="shrink-0 rounded bg-line px-1 text-[11px] font-medium text-muted" title="Served at / (site start page)">/</span>
            )}
            {dragEnabled && (
              <button
                {...attributes}
                {...listeners}
                tabIndex={0}
                aria-label={`Drag to reorder ${node.name}`}
                title="Drag to reorder (Space, then arrow keys), or drop onto a page to nest inside it"
                onClick={(e) => e.stopPropagation()}
                className="ml-auto cursor-grab text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
              >
                <Icon.Grip width={14} height={14} />
              </button>
            )}
            <RowMarker node={node} locale={locale} ind={ind} dragEnabled={dragEnabled} />
          </div>
        </Ctx.Trigger>
        <Ctx.Portal>
          <Ctx.Content className="z-50 min-w-[180px] overflow-hidden rounded-lg border border-line bg-panel p-1 shadow-pop">
            <RowMenuItems
              {...props}
              translated={ind.translated}
              isStartPage={isStartPage}
              onDuplicate={() => duplicate.mutate()}
              onSetStart={(id) => setStart.mutate(id)}
              onDeleteVariant={() => setConfirmDelVariant(true)}
              onTrash={() =>
                confirm.ask({
                  title: `Move “${node.name}” to trash?`,
                  description:
                    "This unpublishes the page and its whole subtree, so it disappears from the live site immediately. You can restore it from Trash.",
                  confirmLabel: "Move to trash",
                  onConfirm: () => trash.mutate(),
                })
              }
            />
          </Ctx.Content>
        </Ctx.Portal>
      </Ctx.Root>
      {confirmDelVariant && (
        <DeleteVariantDialog
          name={node.name}
          locale={locale}
          pending={deleteVariant.isPending}
          onConfirm={() => { deleteVariant.mutate(); setConfirmDelVariant(false); }}
          onClose={() => setConfirmDelVariant(false)}
        />
      )}
      {confirm.dialog}
      </div>
      {node.hasChildren && isOpen && depth < MAX_TREE_DEPTH && !props.ancestors.has(node.documentId) && (
        <Level
          {...props}
          parentId={node.documentId}
          depth={depth + 1}
          ancestors={new Set([...props.ancestors, node.documentId])}
          parentChildSort={node.childSort}
        />
      )}
    </li>
  );
}

function CtxItem({ children, onSelect, destructive }: { children: React.ReactNode; onSelect: () => void; destructive?: boolean }) {
  return (
    <Ctx.Item
      onSelect={onSelect}
      className={`cursor-pointer rounded-(--radius) px-2.5 py-1.5 text-sm outline-hidden ${
        destructive
          ? "text-danger data-highlighted:bg-danger/10"
          : "text-fg data-highlighted:bg-accent/10 data-highlighted:text-accent-700"
      }`}
    >
      {children}
    </Ctx.Item>
  );
}

type PageRef = { documentId: string; name: string; parentId: string | null };

function MoveDialog({ node, onClose }: { node: { documentId: string; name: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState<string>("__root__");
  const pages = useQuery({ queryKey: ["pages"], queryFn: ({ signal }) => api.pages(signal) });
  const all: PageRef[] = pages.data ?? [];

  const excluded = new Set<string>([node.documentId]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const p of all) {
      if (p.parentId && excluded.has(p.parentId) && !excluded.has(p.documentId)) {
        excluded.add(p.documentId);
        changed = true;
      }
    }
  }
  const byId = new Map(all.map((p) => [p.documentId, p]));
  const pathLabel = (p: PageRef): string => {
    const segs: string[] = [];
    const guard = new Set<string>();
    let cur: PageRef | undefined = p;
    while (cur && !guard.has(cur.documentId)) {
      guard.add(cur.documentId);
      segs.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return segs.join(" / ");
  };
  const candidates = all.filter((p) => !excluded.has(p.documentId)).sort((a, b) => pathLabel(a).localeCompare(pathLabel(b)));

  const move = useMutation({
    mutationFn: () => api.move(node.documentId, { parentId: target === "__root__" ? null : target }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["pages"] });
      void qc.invalidateQueries({ queryKey: ["content", node.documentId] });
      toast.success("Page moved", node.name);
      onClose();
    },
    onError: (e) => toast.error("Couldn’t move", (e).message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Move “${node.name}”`} description="Choose a new parent. The page and its children keep their content; the URL updates to match the new position." size="md">
        <label className="field-label" htmlFor="mv-target">New parent</label>
        <select id="mv-target" className="field-input mb-4" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="New parent">
          <option value="__root__">— Top level —</option>
          {candidates.map((p) => (
            <option key={p.documentId} value={p.documentId}>{pathLabel(p)}</option>
          ))}
        </select>
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={move.isPending} onClick={() => move.mutate()}>
            {move.isPending ? "Moving…" : "Move here"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const SORT_KEYS: Array<{ value: string; label: string; hint?: string }> = [
  { value: "manual", label: "Manual (drag & drop)" },
  { value: "name", label: "Name" },
  { value: "publishedAt", label: "Published", hint: "The type’s publish date field when it has one (an imported article’s own date), otherwise when the page first went live. Republishing doesn’t move it." },
  { value: "modifiedAt", label: "Modified", hint: "When the page last went live with a change. Unpublished drafts don’t count." },
  { value: "createdAt", label: "Created in the CMS", hint: "When the page was made here, which for imported content is the import." },
  { value: "__field__", label: "A content field…" },
];

function directionLabels(key: string): [string, string] {
  if (key === "name") return ["Z–A", "A–Z"];
  if (key === "__field__") return ["Descending (newest / highest first)", "Ascending (oldest / lowest first)"];
  return ["Newest first", "Oldest first"];
}

function SortChildrenDialog({ node, onClose }: { node: { documentId: string; name: string; childSort: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const bare = node.childSort.replace(/^-/, "");
  const isKey = SORT_KEYS.some((k) => k.value === bare && k.value !== "__field__");
  const [key, setKey] = useState<string>(isKey ? bare : "__field__");
  const [field, setField] = useState<string>(isKey ? "" : bare.replace(/^data\./, ""));
  const [descending, setDescending] = useState<boolean>(node.childSort === "manual" ? true : node.childSort.startsWith("-"));
  const rule = key === "manual" ? "manual" : `${descending ? "-" : ""}${key === "__field__" ? `data.${field.trim()}` : key}`;
  const fieldValid = key !== "__field__" || /^[A-Za-z][A-Za-z0-9_]*$/.test(field.trim());
  const hint = SORT_KEYS.find((k) => k.value === key)?.hint;
  const dateFields = [...new Set((types.data ?? []).filter((t) => t.kind === "page").flatMap((t) => t.fields.filter((f) => f.type === "datetime").map((f) => f.name)))].sort();
  const directions = directionLabels(key);

  const save = useMutation({
    mutationFn: () => api.setChildSort(node.documentId, rule),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tree"] });
      toast.success("Child order updated", rule === "manual" ? "Back to manual drag & drop order." : `Children now sort by ${rule}.`);
      onClose();
    },
    onError: (e) => toast.error("Couldn’t set child order", (e).message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={`Sort children of “${node.name}”`}
        description="The rule orders the children in this tree and as the default order in the Delivery API. Manual restores drag & drop."
        size="md"
      >
        <label className="field-label" htmlFor="cs-rule">Order children by</label>
        <select
          id="cs-rule"
          className="field-input mb-3"
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            setDescending(e.target.value !== "name");
          }}
        >
          {SORT_KEYS.map((k) => (
            <option key={k.value} value={k.value}>{k.label}</option>
          ))}
        </select>
        {hint && <p className="-mt-2 mb-3 text-xs text-muted">{hint}</p>}
        {key === "__field__" && (
          <>
            <label className="field-label" htmlFor="cs-field">Field name</label>
            <input
              id="cs-field"
              className="field-input mb-3"
              value={field}
              onChange={(e) => setField(e.target.value)}
              placeholder={dateFields[0] ? `e.g. ${dateFields[0]}` : "e.g. publishDate"}
              list="cs-field-options"
              aria-label="Field name"
            />
            <datalist id="cs-field-options">
              {dateFields.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </datalist>
            <p className="-mt-2 mb-3 text-xs text-muted">
              Only fields delivered as public can order the public list; children missing the field sort last.
            </p>
          </>
        )}
        {key !== "manual" && (
          <>
            <label className="field-label" htmlFor="cs-dir">Direction</label>
            <select id="cs-dir" className="field-input mb-3" value={descending ? "desc" : "asc"} onChange={(e) => setDescending(e.target.value === "desc")}>
              <option value="desc">{directions[0]}</option>
              <option value="asc">{directions[1]}</option>
            </select>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!fieldValid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save order"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CreateDialog(props: {
  parentId: string | null;
  types: ContentTypeDef[];
  locale: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const qc = useQueryClient();
  // Why: The dialog can mount before the types load, so the type is derived; as state it stayed empty and Create was disabled.
  const [chosenType, setChosenType] = useState("");
  const type = chosenType || props.types[0]?.name || "";
  const [name, setName] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);
  const create = useMutation({
    mutationFn: () => api.create({ type, parentId: props.parentId, locale: props.locale, name }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ["tree", props.parentId ?? "root"] });
      props.onCreated(created.documentId);
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && props.onClose()}>
      <DialogContent title="Create content" description={props.parentId ? "As a child of the selected page." : undefined} size="sm">
        <label className="field-label" htmlFor="ctype">Content type</label>
        <TypePicker id="ctype" label="Content type" types={props.types} value={type} onChange={setChosenType} />
        <label className="field-label" htmlFor="cname">Name</label>
        <input ref={nameRef} id="cname" aria-label="Name" className="field-input mb-4" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. About us" />
        {create.isError && <p role="alert" className="mb-3 text-sm text-danger">{(create.error).message}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={props.onClose}>Cancel</button>
          <button className="btn-primary" disabled={!name || !type || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? "Creating…" : "Create"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
