import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { duplicateFieldKeys, fieldKeyFromLabel, isFormFieldType, partTypeNames } from "@paperboy/shared";
import { DRAG_MIME } from "@paperboycms/preview/protocol";
import { allowedBlockTypesFor } from "../../lib/area-add.js";
import { newBlock } from "../../lib/block-drop.js";
import { blocksOf, blockSummary, type BlockPath } from "../../lib/block-path.js";
import { parseDragPayload } from "../../lib/drag-payload.js";
import { errorMessage } from "../../lib/narrow.js";
import { referenceBadge } from "../../lib/reference-badge.js";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../ui/menu.js";
import type { BlockDisplayOption, BlockInstance, BlockSummary, ContentTypeDef, FieldDef, PageSummary } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { fieldWidthClass } from "../../lib/field-width.js";
import { Icon } from "../../lib/icons.js";
import { TypeIcon } from "../../lib/typeIcons.js";
import { FieldControl } from "./FieldControl.js";
import { FormQuestionEditor } from "./FormQuestionEditor.js";
import { useToast } from "../ui/toast.js";
import { SharedBlockPicker } from "./SharedBlockPicker.js";

interface Props {
  field: FieldDef;
  value: BlockInstance[];
  onChange: (next: BlockInstance[]) => void;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
  disabled?: boolean;
  depth?: number;
}

const DISPLAY_OPTIONS: BlockDisplayOption[] = ["automatic", "full", "wide", "narrow"];
const MAX_AREA_DEPTH = 4;

// Why: The offset and the height must share one px value, or stacked headers underlap when the root font size changes.
const OPEN_HEADER_PX = 36;

function isTeaserRef(block: BlockInstance, types: ContentTypeDef[]): boolean {
  return block.ref !== null && types.find((t) => t.name === block.blockType)?.kind === "page";
}

function emptyAreaText({ dropOver, disabled, isQuestionArea }: { dropOver: boolean; disabled: boolean; isQuestionArea: boolean }): string {
  if (dropOver) return "Drop it here";
  if (disabled) return "You don\u2019t have permission to edit this area.";
  return isQuestionArea ? "No questions yet." : "Nothing here yet.";
}

const ONDEMAND = "transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100";

export function ContentArea({ field, value, onChange, types, sharedBlocks, disabled = false, depth = 0, openPath, onOpenPath }: Props) {
  const addRef = useRef<HTMLSpanElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const blocks = value ?? [];
  const duplicateKeys = duplicateFieldKeys(blocks);
  const nestedOnlyTypes = useMemo(() => partTypeNames(types), [types]);
  const allowed = allowedBlockTypesFor(field, types);
  const isQuestionArea = allowed.length > 0 && allowed.every((t) => isFormFieldType(t.name));
  const pages = useQuery({ queryKey: ["pages"], queryFn: ({ signal }) => api.pages(signal) });

  const refTarget = (ref: string | null): BlockSummary | PageSummary | undefined =>
    ref === null
      ? undefined
      : (sharedBlocks.find((s) => s.documentId === ref) ?? pages.data?.find((p) => p.documentId === ref));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const toast = useToast();
  const qc = useQueryClient();

  const hasTeaserRefs = blocks.some((b) => isTeaserRef(b, types));
  const hasSharedRefs = blocks.some((b) => b.ref !== null && !isTeaserRef(b, types));

  function addInline(blockType: string) {
    const block = newBlock({ blockType, inline: {} });
    onChange([...blocks, block]);
    if (onOpenPath && openPath) onOpenPath([...openPath.slice(0, depth), { field: field.name, key: block.key }]);
  }
  function addShared(documentId: string, blockType: string) {
    onChange([...blocks, newBlock({ blockType, ref: documentId })]);
  }

  const imageCandidates = allowed.filter((t) => t.kind === "block" && t.fields.some((f) => f.type === "image"));
  const [imagePicker, setImagePicker] = useState<{ x: number; y: number; documentId: string; index: number } | null>(null);
  const [pickerOpen, setPickerOpen] = useState<{ x: number; y: number } | null>(null);
  function closePickers() {
    setPickerOpen(null);
    setImagePicker(null);
    addButtonRef.current?.focus();
  }

  function dropIndex(e: React.DragEvent<HTMLElement>): number {
    const rows = e.currentTarget.querySelectorAll(":scope > ul > li");
    let index = blocks.length;
    rows.forEach((row, i) => {
      const r = row.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2 && i < index) index = i;
    });
    return index;
  }

  function insertImageBlock(blockType: string, documentId: string, index: number) {
    const type = allowed.find((t) => t.name === blockType);
    const imageField = type?.fields.find((f) => f.type === "image");
    if (!imageField) return;
    const next = [...blocks];
    next.splice(index, 0, newBlock({ blockType, inline: { [imageField.name]: documentId } }));
    onChange(next);
  }

  function dropImage(documentId: string, index: number, at: { x: number; y: number }) {
    const [first, ...others] = imageCandidates;
    if (!first) {
      toast.error("Can’t drop an image here", "No block allowed in this area has an image field.");
      return;
    }
    if (others.length === 0) {
      insertImageBlock(first.name, documentId, index);
      return;
    }
    setImagePicker({ ...at, documentId, index });
  }

  async function dropFile(file: File, index: number, at: { x: number; y: number }) {
    if (!file.type.startsWith("image/")) {
      toast.error("Only images can be dropped here", file.name);
      return;
    }
    try {
      const asset = await api.uploadAsset(file);
      void qc.invalidateQueries({ queryKey: ["assets"] });
      dropImage(asset.documentId, index, at);
    } catch (err) {
      toast.error("Upload failed", errorMessage(err));
    }
  }

  const [dropOver, setDropOver] = useState(false);
  function onDrop(e: React.DragEvent<HTMLElement>) {
    setDropOver(false);
    const at = { x: e.clientX, y: e.clientY };
    const index = dropIndex(e);

    // Why: A native image drag also carries the image as a file, so checking files first would upload a duplicate of the asset.
    const raw = e.dataTransfer.getData(DRAG_MIME);
    if (raw) {
      e.preventDefault();
      e.stopPropagation();
      const p = parseDragPayload(raw);
      if (p?.kind === "media" && p.documentId) {
        if (p.url?.endsWith(".pdf")) {
          toast.error("Can’t drop a PDF here", "Content-area image drops take images.");
          return;
        }
        dropImage(p.documentId, index, at);
        return;
      }
      if (!p?.documentId || !p.blockType) return;
      if (p.kind === "block") {
        const named = field.allowedBlocks.includes(p.blockType);
        if (field.allowedBlocks.length && !named) {
          toast.error("Can’t drop that block here", `This area doesn’t allow ${p.blockType}.`);
          return;
        }
        if (!field.allowedBlocks.length && nestedOnlyTypes.has(p.blockType)) {
          toast.error(
            "Can’t drop that block here",
            `${p.blockType} is a part — it belongs inside the type that lists it, not loose in a page.`,
          );
          return;
        }
        addShared(p.documentId, p.blockType);
      } else if (p.kind === "page") {
        addShared(p.documentId, p.blockType);
      }
      return;
    }

    const file = e.dataTransfer.files[0];
    if (file) {
      e.preventDefault();
      e.stopPropagation(); // Why: Content areas can nest, and the parent area would insert the same drop again.
      void dropFile(file, index, at);
    }
  }
  function updateBlock(key: string, patch: Partial<BlockInstance>) {
    onChange(blocks.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  }
  function removeBlock(key: string) {
    onChange(blocks.filter((b) => b.key !== key));
  }
  function move(key: string, dir: -1 | 1) {
    const i = blocks.findIndex((b) => b.key === key);
    const j = i + dir;
    if (j < 0 || j >= blocks.length) return;
    onChange(arrayMove(blocks, i, j));
  }

  function onDragEnd(e: DragEndEvent) {
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : null;
    if (overId && activeId !== overId) {
      const from = blocks.findIndex((b) => b.key === activeId);
      const to = blocks.findIndex((b) => b.key === overId);
      if (from >= 0 && to >= 0) onChange(arrayMove(blocks, from, to));
    }
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <div
        data-testid={`content-area-${field.name}`}
        className={`rounded-md border-2 border-dashed p-2 transition-colors ${dropOver ? "border-accent bg-accent/10" : "border-line bg-canvas/60"}`}
        onDragOver={(e) => {
          if (disabled) return;
          if (e.dataTransfer.types.includes(DRAG_MIME) || e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDropOver(true);
          }
        }}
        onDragLeave={() => setDropOver(false)}
        onDrop={onDrop}
      >
        {blocks.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted">
            {emptyAreaText({ dropOver, disabled, isQuestionArea })}
          </p>
        ) : (
          <SortableContext items={blocks.map((b) => b.key)} strategy={verticalListSortingStrategy}>
            <ul className="m-0 list-none space-y-2 p-0">
              {blocks.map((b, i) => (
                <SortableBlock
                  key={b.key}
                  index={i}
                  block={b}
                  type={types.find((t) => t.name === b.blockType)}
                  refTarget={refTarget(b.ref)}
                  onUpdate={(patch) => updateBlock(b.key, patch)}
                  onRemove={() => removeBlock(b.key)}
                  onMove={(d) => move(b.key, d)}
                  open={openPath?.[depth]?.key === b.key}
                  onToggle={
                    onOpenPath && openPath
                      ? () =>
                          onOpenPath(
                            openPath[depth]?.key === b.key
                              ? openPath.slice(0, depth)
                              : [...openPath.slice(0, depth), { field: field.name, key: b.key }],
                          )
                      : undefined
                  }
                  openPath={openPath}
                  onOpenPath={onOpenPath}
                  disabled={disabled}
                  types={types}
                  sharedBlocks={sharedBlocks}
                  depth={depth}
                  duplicateKeys={duplicateKeys}
                />
              ))}
            </ul>
          </SortableContext>
        )}

        {hasTeaserRefs && (
          <p className="px-1 pt-2 text-xs text-muted">
            Pages here render as teasers — compact cards linking to the page. Edit the page itself from the tree.
          </p>
        )}
        {hasSharedRefs && (
          <p className="px-1 pt-2 text-xs text-muted">
            Shared blocks are edited from their own page in the tree — changes apply everywhere they are used.
          </p>
        )}

        {!disabled && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-2">
            <Menu>
              <MenuTrigger asChild>
                <button ref={addButtonRef} type="button" className="btn-subtle px-2 py-1 text-xs">
                  <Icon.Plus width={14} height={14} />
                  {isQuestionArea ? "Add question" : "Add block"}
                </button>
              </MenuTrigger>
              <MenuContent align="start" label="Block palette">
                {allowed.map((t) => (
                  <MenuItem key={t.name} onSelect={() => addInline(t.name)}>
                    <TypeIcon name={t.icon} fallback="blocks" width={15} height={15} className="shrink-0 text-muted" />
                    {t.displayName}
                  </MenuItem>
                ))}
                {allowed.length > 0 && <MenuSeparator />}
                <MenuItem
                  onSelect={() => {
                    const r = addRef.current?.getBoundingClientRect();
                    setPickerOpen({ x: r?.left ?? 0, y: (r?.bottom ?? 0) + 4 });
                  }}
                >
                  Existing block…
                </MenuItem>
              </MenuContent>
            </Menu>

            <span ref={addRef} className="text-xs text-muted">
              {isQuestionArea ? "in the order visitors answer them" : "or drag in a shared block, a page, or an image"}
            </span>

            {pickerOpen && (
              <SharedBlockPicker
                at={pickerOpen}
                allowedBlocks={field.allowedBlocks}
                nestedOnlyTypes={nestedOnlyTypes}
                sharedBlocks={sharedBlocks}
                pages={pages.data ?? []}
                onPick={(documentId, blockType) => {
                  addShared(documentId, blockType);
                  closePickers();
                }}
                onClose={closePickers}
              />
            )}
          </div>
        )}
      </div>

      {imagePicker && (
        <ImageBlockPicker
          at={imagePicker}
          candidates={imageCandidates}
          onPick={(blockType) => {
            insertImageBlock(blockType, imagePicker.documentId, imagePicker.index);
            closePickers();
          }}
          onClose={closePickers}
        />
      )}
    </DndContext>
  );
}

function ImageBlockPicker({
  at,
  candidates,
  onPick,
  onClose,
}: {
  at: { x: number; y: number };
  candidates: ContentTypeDef[];
  onPick: (blockType: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} aria-hidden />
      <div
        role="menu"
        aria-label="Insert image as block"
        className="fixed z-50 w-52 rounded-(--radius) border border-line bg-panel p-1 shadow-pop"
        style={{ left: Math.min(at.x, window.innerWidth - 220), top: Math.min(at.y, window.innerHeight - 40 * candidates.length - 16) }}
      >
        <p className="px-2 py-1 group-label">Insert image as…</p>
        {candidates.map((t) => (
          <button
            key={t.name}
            role="menuitem"
            type="button"
            className="block w-full rounded px-2 py-1.5 text-left text-sm text-fg hover:bg-canvas"
            onClick={() => onPick(t.name)}
          >
            {t.displayName}
          </button>
        ))}
      </div>
    </>
  );
}

// Why: Stored answers are keyed by the field key, so a label edit may only fill an empty key, never change one.
function withDerivedKey(block: BlockInstance, fieldName: string, value: unknown): Record<string, unknown> {
  const inline = { ...block.inline };
  if (fieldName !== "label" || !isFormFieldType(block.blockType)) return inline;
  if (typeof inline.name === "string" && inline.name.trim()) return inline;
  const derived = fieldKeyFromLabel(typeof value === "string" ? value : "");
  return derived ? { ...inline, name: derived } : inline;
}

function describeRow({ block, type, types, refTarget, lang, duplicateKeys }: {
  block: BlockInstance;
  type?: ContentTypeDef;
  types: ContentTypeDef[];
  refTarget?: BlockSummary | PageSummary;
  lang: string | null;
  duplicateKeys: Set<string>;
}) {
  const isShared = block.ref !== null;
  const isTeaser = isTeaserRef(block, types);
  const isFormField = !isShared && isFormFieldType(block.blockType);
  const typeName = type?.displayName ?? block.blockType;

  const rowName = isShared ? (refTarget?.name ?? typeName) : typeName;
  const summary = isShared ? referenceSummary(type, isTeaser) : blockSummary(block, type);

  const refHref = refTarget ? `/edit/${block.ref}${lang ? `?lang=${encodeURIComponent(lang)}` : ""}` : null;

  return { isTeaser, isFormField, clashingKey: isFormField ? clashingKeyOf(block, duplicateKeys) : "", rowName, summary, refHref };
}

function referenceSummary(type: ContentTypeDef | undefined, isTeaser: boolean): string {
  return isTeaser ? `${type?.displayName ?? "page"} · teaser` : `${type?.displayName ?? "block"} · shared`;
}

function clashingKeyOf(block: BlockInstance, duplicateKeys: Set<string>): string {
  const storedKey = (block.inline ?? {}).name;
  const ownKey = typeof storedKey === "string" ? storedKey.trim() : "";
  return ownKey && duplicateKeys.has(ownKey) ? ownKey : "";
}

function RowTitle({ type, isTeaser, rowName, summary, canOpen, isOpen, onToggle, toggleRef }: {
  type?: ContentTypeDef;
  isTeaser: boolean;
  rowName: string;
  summary: string;
  canOpen: boolean;
  isOpen: boolean;
  onToggle?: () => void;
  toggleRef: React.RefObject<HTMLButtonElement | null>;
}) {
  if (!canOpen) {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-[18px]">
        <TypeIcon name={type?.icon} fallback={isTeaser ? "file" : "blocks"} width={15} height={15} className="shrink-0 text-muted" />
        <span className="shrink-0 text-[13px] font-medium text-fg">{rowName}</span>
        {summary && <span className="min-w-0 flex-1 truncate text-xs text-muted">{summary}</span>}
      </span>
    );
  }
  return (
    <button
      ref={toggleRef}
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
    >
      <Icon.Chevron
        width={14}
        height={14}
        className={`shrink-0 transition-transform ${isOpen ? "rotate-90 text-fg" : "text-muted"}`}
      />
      <TypeIcon name={type?.icon} fallback={isTeaser ? "file" : "blocks"} width={15} height={15} className="shrink-0 text-muted" />
      <span className="shrink-0 text-[13px] font-medium text-fg">{rowName}</span>
      {!isOpen && summary && <span className="min-w-0 flex-1 truncate text-xs text-muted">{summary}</span>}
    </button>
  );
}

function RowBadges({ refBadge, rowName, isTeaser, clashingKey, display, isOpen }: {
  refBadge: ReturnType<typeof referenceBadge>;
  rowName: string;
  isTeaser: boolean;
  clashingKey: string;
  display: BlockDisplayOption;
  isOpen: boolean;
}) {
  return (
    <>
      {refBadge === "draft" && (
        <span
          className="shrink-0 rounded bg-draft/15 px-1.5 py-0.5 text-[11px] font-medium text-draft"
          title={`"${rowName}" has never been published, so this block is missing from the live site. It still shows here and in preview. Open it from the tree${isTeaser ? "" : " or the Assets pane"} and publish it.`}
        >
          Draft
        </span>
      )}

      {clashingKey && (
        <span
          className="shrink-0 rounded bg-draft/15 px-1.5 py-0.5 text-[11px] font-medium text-draft"
          title={`Another field already uses the key "${clashingKey}", so only the first one reaches the form. Give this field a key of its own.`}
        >
          duplicate key
        </span>
      )}

      {display !== "automatic" && (
        <span className={`${isOpen ? "" : ONDEMAND} shrink-0 text-xs text-muted`}>{display}</span>
      )}
    </>
  );
}

function RowMenu({ rowName, display, isTeaser, refHref, canOpen, isOpen, disabled, onToggle, onMove, onUpdate, onRemove }: {
  rowName: string;
  display: BlockDisplayOption;
  isTeaser: boolean;
  refHref: string | null;
  canOpen: boolean;
  isOpen: boolean;
  disabled: boolean;
  onToggle?: () => void;
  onMove: (d: -1 | 1) => void;
  onUpdate: (patch: Partial<BlockInstance>) => void;
  onRemove: () => void;
}) {
  const navigate = useNavigate();
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className={`${isOpen ? "" : ONDEMAND} shrink-0 rounded p-1 text-muted hover:bg-line`}
          aria-label={`Actions for ${rowName}`}
        >
          <Icon.Dots width={16} height={16} />
        </button>
      </MenuTrigger>
      <MenuContent>
        {canOpen && <MenuItem onSelect={onToggle}>{isOpen ? "Close" : "Edit"}</MenuItem>}
        {refHref && (
          <MenuItem onSelect={() => void navigate(refHref)}>
            {isTeaser ? "Edit page" : "Edit block"}
          </MenuItem>
        )}
        <MenuItem onSelect={() => onMove(-1)} disabled={disabled}>Move up</MenuItem>
        <MenuItem onSelect={() => onMove(1)} disabled={disabled}>Move down</MenuItem>
        <MenuSeparator />
        <MenuLabel>Display</MenuLabel>
        {DISPLAY_OPTIONS.map((d) => (
          <MenuItem key={d} onSelect={() => onUpdate({ display: d })} disabled={disabled}>
            {display === d ? `\u2713 ${d}` : d}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onSelect={onRemove} destructive disabled={disabled}>Remove block</MenuItem>
      </MenuContent>
    </Menu>
  );
}

// Why: A commit handler on every text field would mark the document dirty just from tabbing through it.
function OpenBlockFields({ block, index, type, isFormField, onUpdate, openPath, onOpenPath, disabled, types, sharedBlocks, depth }: {
  block: BlockInstance;
  index: number;
  type: ContentTypeDef;
  isFormField: boolean;
  onUpdate: (patch: Partial<BlockInstance>) => void;
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
  disabled: boolean;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  depth: number;
}) {
  const leafField = (f: FieldDef, custom?: React.ReactNode) => (
    <div key={f.name} className={fieldWidthClass(f)} {...(depth === 0 ? { "data-pb-prop": f.name, "data-pb-prop-block": index } : {})}>
      {custom ?? (
        <BlockField field={f} fieldId={`bf-${block.key}-${f.name}`} value={(block.inline ?? {})[f.name]}
          disabled={disabled}
          types={types}
          sharedBlocks={sharedBlocks}
          depth={depth}
          openPath={openPath}
          onOpenPath={onOpenPath}
          onChange={(v) => onUpdate({ inline: { ...block.inline, [f.name]: v } })}
          onCommit={isFormField && f.name === "label"
            ? (v) => onUpdate({ inline: { ...withDerivedKey(block, f.name, v), [f.name]: v } })
            : undefined} />
      )}
    </div>
  );
  return (
    <div className="space-y-5 px-2.5 pb-3 pt-2.5">
      {isFormField
        ? <FormQuestionEditor type={type} block={block} disabled={disabled} onUpdate={onUpdate} renderField={leafField} />
        // Why: Passed point-free, map's index would land in leafField's custom slot and be rendered.
        : type.fields.map((f) => leafField(f))}
    </div>
  );
}

function SortableBlock({
  block,
  index,
  type,
  refTarget,
  onUpdate,
  onRemove,
  onMove,
  open = false,
  onToggle,
  openPath,
  onOpenPath,
  disabled = false,
  types,
  sharedBlocks,
  depth,
  duplicateKeys,
}: {
  block: BlockInstance;
  index: number;
  type?: ContentTypeDef;
  refTarget?: BlockSummary | PageSummary;
  onUpdate: (patch: Partial<BlockInstance>) => void;
  onRemove: () => void;
  onMove: (d: -1 | 1) => void;
  open?: boolean;
  onToggle?: () => void;
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
  disabled?: boolean;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  depth: number;
  duplicateKeys: Set<string>;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.key, disabled });
  const rowRef = useRef<HTMLLIElement | null>(null);
  const lang = useSearchParams()[0].get("lang");
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const style = { transform: CSS.Transform.toString(transform), transition };
  const { isTeaser, isFormField, clashingKey, rowName, summary, refHref } = describeRow({ block, type, types, refTarget, lang, duplicateKeys });

  const canOpen = Boolean(onToggle) && block.ref === null && Boolean(type);
  const isOpen = open && canOpen;

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      rowRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "nearest",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  return (
    <li
      id={`pb-block-${index}`}
      ref={(node) => {
        setNodeRef(node);
        rowRef.current = node;
      }}
      style={style}
      className={`group/row rounded-(--radius-field) border ${
        isOpen ? "border-accent/40 border-l-[3px] border-l-accent bg-fg/[0.04] shadow-panel" : "border-line bg-panel"
      } ${isDragging ? "opacity-60 ring-2 ring-accent" : ""}`}
    >
      <div
        className={`flex items-center gap-1.5 px-1.5 ${isOpen ? "sticky z-10 rounded-t-[calc(var(--radius-field)-1px)] border-b border-accent/20 bg-accent-50" : ""}`}
        style={isOpen ? { top: depth * OPEN_HEADER_PX, height: OPEN_HEADER_PX } : undefined}
      >
        <button {...attributes} {...listeners} className={`${isOpen ? "" : ONDEMAND} cursor-grab p-1 text-muted active:cursor-grabbing`} aria-label="Drag to reorder">
          <Icon.Grip width={16} height={16} />
        </button>

        <RowTitle type={type} isTeaser={isTeaser} rowName={rowName} summary={summary} canOpen={canOpen} isOpen={isOpen} onToggle={onToggle} toggleRef={toggleRef} />

        <RowBadges refBadge={referenceBadge(refTarget)} rowName={rowName} isTeaser={isTeaser} clashingKey={clashingKey} display={block.display} isOpen={isOpen} />

        <RowMenu
          rowName={rowName}
          display={block.display}
          isTeaser={isTeaser}
          refHref={refHref}
          canOpen={canOpen}
          isOpen={isOpen}
          disabled={disabled}
          onToggle={onToggle}
          onMove={onMove}
          onUpdate={onUpdate}
          onRemove={onRemove}
        />
      </div>

      {isOpen && type && (
        <OpenBlockFields
          block={block}
          index={index}
          type={type}
          isFormField={isFormField}
          onUpdate={onUpdate}
          openPath={openPath}
          onOpenPath={onOpenPath}
          disabled={disabled}
          types={types}
          sharedBlocks={sharedBlocks}
          depth={depth}
        />
      )}

      {isOpen && type && (
        <button
          type="button"
          // Why: Collapsing unmounts this button, which would drop keyboard focus to the body.
          onClick={() => {
            onToggle?.();
            toggleRef.current?.focus();
          }}
          className="flex w-full items-center gap-1.5 rounded-b-[calc(var(--radius-field)-1px)] border-t border-accent/20 bg-accent-50 px-2.5 py-1.5 text-xs font-medium text-accent-700"
        >
          <Icon.Chevron width={13} height={13} className="-rotate-90" />
          Collapse {type.displayName}
        </button>
      )}
    </li>
  );
}

function BlockField({ field, fieldId, value, onChange, onCommit, disabled = false, types, sharedBlocks, depth, openPath, onOpenPath }: {
  field: FieldDef;
  fieldId: string;
  value: unknown;
  onChange: (v: unknown) => void;
  onCommit?: (v: string) => void;
  disabled?: boolean;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  depth: number;
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
}) {
  const id = fieldId;
  if (field.type === "contentArea") {
    return (
      <div>
        <div className="field-label">{field.displayName}</div>
        {field.helpText && <p className="mb-1 text-xs text-muted">{field.helpText}</p>}
        {depth + 1 >= MAX_AREA_DEPTH ? (
          <p className="rounded border border-dashed border-line px-2 py-1.5 text-xs text-muted">
            Nested too deep to edit inline — add this as a shared block and edit it from the Assets pane.
          </p>
        ) : (
          <ContentArea
            field={field}
            value={blocksOf(value)}
            onChange={onChange}
            types={types}
            sharedBlocks={sharedBlocks}
            disabled={disabled}
            depth={depth + 1}
            openPath={openPath}
            onOpenPath={onOpenPath}
          />
        )}
      </div>
    );
  }
  return <FieldControl field={field} id={id} value={value} onChange={onChange} onCommit={onCommit} disabled={disabled} types={types} />;
}
