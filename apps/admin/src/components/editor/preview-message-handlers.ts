import type { ContentTypeDef, FieldDef } from "@paperboy/shared";
import type { AddBlockMessage, DropMessage, EditMessage, PaperboyMessage, RectMessage } from "@paperboycms/preview/protocol";
import { blockInstanceFromDrop, type DropPayload, newBlockKey } from "../../lib/block-drop.js";
import { blockAtPath, type BlockPath, blocksOf, resolveBlockPath } from "../../lib/block-path.js";
import { postCaret } from "../../lib/caret.js";
import { opeAction, type OpeAction, type OpeMode } from "../../lib/ope-target.js";
import type { useToast } from "../ui/toast.js";
import { insertBlock } from "./block-edits.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { OnPageEditing } from "./useOnPageEditing.js";

export interface PreviewSessionState {
  externalPreview: boolean;
  standalone: boolean;
  canEdit: boolean;
  opeMode: OpeMode;
}

export interface PreviewMessageContext {
  type: ContentTypeDef | undefined;
  types: ContentTypeDef[];
  nestedOnlyTypeNames: ReadonlySet<string>;
  toast: ReturnType<typeof useToast>;
  doc: Pick<DocumentForm, "latest" | "patch" | "setField">;
  overlay: Pick<OnPageEditing, "currentOverlay" | "openOverlay" | "moveOverlay">;
  showGroup: (group: string) => void;
  openBlock: (path: BlockPath) => void;
  later: (fn: () => void, ms: number) => void;
}

export function handlePreviewMessage(ctx: PreviewMessageContext, state: PreviewSessionState, parsed: PaperboyMessage): void {
  const msg = state.standalone ? asDocumentMessage(parsed, ctx.type?.name) : parsed;
  // Block preview (standalone route or a borrowed page): the bridge
  // reports the FRAMED render's fields/indexes — routing its edit/drop
  // messages into this document would write to the wrong fields.
  // Read-only, deliberately.
  if (state.externalPreview && (msg.type === "paperboy:edit" || msg.type === "paperboy:drop" || msg.type === "paperboy:add-block")) return;
  // Write-intent messages from a read-only session: say so instead of a
  // silent no-op (the preview shows the affordances either way — the bridge
  // can't know this user's permissions).
  if ((msg.type === "paperboy:drop" || msg.type === "paperboy:add-block") && !state.canEdit) {
    ctx.toast.toast({ title: "View only", description: "You don’t have permission to change this content.", variant: "info" });
    return;
  }
  if (msg.type === "paperboy:rect") trackOverlayRect(ctx, msg);
  else if (msg.type === "paperboy:drop") dropBlock(ctx, msg);
  else if (msg.type === "paperboy:add-block") openBlockPalette(ctx, msg);
  else if (msg.type === "paperboy:edit") editClicked(ctx, state.opeMode, msg);
}

// A standalone route that still wraps the block in its own marker (older
// frontends) reports the document's fields as block 0 of no area. That is
// this document, never "block 0 of one of its areas" (#99).
function asDocumentMessage(msg: PaperboyMessage, typeName: string | undefined): PaperboyMessage {
  if (msg.type !== "paperboy:edit" && msg.type !== "paperboy:rect") return msg;
  if (msg.blockIndex !== 0) return msg;
  if ("path" in msg && msg.path?.length) return msg;
  if (msg.type === "paperboy:edit" && msg.blockType != null && msg.blockType !== typeName) return msg;
  return { ...msg, blockIndex: null };
}

function trackOverlayRect(ctx: PreviewMessageContext, msg: RectMessage): void {
  // Anchor update for the open overlay (same field — and same block, when
  // the overlay is scoped to a field inside a block).
  const open = ctx.overlay.currentOverlay();
  if (!msg.rect || !open || msg.field !== open.field) return;
  const sameScope = open.block ? msg.blockIndex === open.block.index : msg.blockIndex == null;
  if (sameScope) ctx.overlay.moveOverlay(msg.rect);
}

interface NamedArea {
  fieldName: string | null;
  containerName: string;
  path: BlockPath | null;
  def: FieldDef | undefined;
}

function namedArea(ctx: PreviewMessageContext, msg: DropMessage | AddBlockMessage): NamedArea {
  const fieldName = typeof msg.field === "string" ? msg.field : null;
  if (!msg.path?.length) {
    const def = ctx.type?.fields.find((f) => f.name === fieldName);
    return { fieldName, containerName: ctx.type?.name ?? "this type", path: null, def };
  }
  const data = ctx.doc.latest()?.data ?? {};
  const path = resolveBlockPath(data, msg.path);
  const parentBlock = path ? blockAtPath(data, path) : null;
  const parentType = parentBlock ? ctx.types.find((t) => t.name === parentBlock.blockType) : undefined;
  const def = parentType?.fields.find((f) => f.name === fieldName && f.type === "contentArea");
  return { fieldName, containerName: parentType?.name ?? "this block", path, def };
}

function dropPayload(raw: unknown): DropPayload {
  if (typeof raw !== "object" || raw === null) return {};
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    kind: "kind" in raw ? text(raw.kind) : undefined,
    documentId: "documentId" in raw ? text(raw.documentId) : undefined,
    blockType: "blockType" in raw ? text(raw.blockType) : undefined,
    name: "name" in raw ? text(raw.name) : undefined,
  };
}

function dropBlock(ctx: PreviewMessageContext, msg: DropMessage): void {
  // A shared block (or page → teaser) was dragged from the Assets pane and
  // dropped onto a content area in the rendered preview. Append/insert it to that
  // field; autosave + the preview reload then show it in place.
  const { fieldName, containerName, path, def } = namedArea(ctx, msg);
  if (!fieldName || !def) {
    // A drop zone whose data-pb-area doesn't name a real field is a
    // frontend annotation bug — surface it instead of swallowing the drop.
    ctx.toast.error("Couldn’t drop here", `The preview marks this area as “${fieldName ?? "?"}”, which isn’t a field of ${containerName}. data-pb-area must name the contentArea field.`);
    return;
  }
  const payload = dropPayload(msg.payload);
  const res = blockInstanceFromDrop(payload, def, newBlockKey(), ctx.nestedOnlyTypeNames);
  if (!res.ok) {
    if (res.reason === "not-allowed") {
      ctx.toast.error("Block not allowed here", `This area doesn’t accept ${payload.blockType ?? "that"} blocks.`);
    }
    return;
  }
  insertBlock(ctx.doc, { field: def.name, path, index: msg.index }, res.block);
  ctx.toast.success("Block added", payload.name ? `Added “${payload.name}”.` : "Added to the content area.");
}

function openBlockPalette(ctx: PreviewMessageContext, msg: AddBlockMessage): void {
  // The editor clicked an area's "＋ Add block" chip (bridge chrome).
  const { fieldName, containerName, path, def } = namedArea(ctx, msg);
  if (!fieldName || def?.type !== "contentArea") {
    const hasArea = (t: ContentTypeDef) => t.fields.some((f) => f.name === fieldName && f.type === "contentArea");
    const isBlockArea = !msg.path?.length && !!fieldName && ctx.types.some((t) => t.kind === "block" && hasArea(t));
    if (isBlockArea) {
      ctx.toast.toast({ title: "This area belongs to a block", description: "Nested areas are edited in the form — open the block in Side by side or All properties to add here.", variant: "info" });
    } else {
      ctx.toast.error("Couldn’t add here", `The preview marks this area as “${fieldName ?? "?"}”, which isn’t a contentArea field of ${containerName}. data-pb-area must name the contentArea field.`);
    }
    return;
  }
  if (!msg.rect) return;
  // Anchor the palette card at the chip (bottom-center of the area rect).
  ctx.overlay.openOverlay({
    field: fieldName,
    add: true,
    rect: msg.rect,
    ox: msg.rect.w / 2,
    oy: msg.rect.h,
    index: msg.index,
    path: path ?? undefined,
  });
}

interface ClickedBlockField {
  area: string;
  group: string;
  key: string;
  def: FieldDef;
  path?: BlockPath;
}

// A field INSIDE a rendered block: the bridge reports the field name PLUS
// the enclosing block's index (and path for nested blocks).
function clickedBlockField(ctx: PreviewMessageContext, msg: EditMessage, fieldName: string): ClickedBlockField | null {
  const data = ctx.doc.latest()?.data ?? {};
  const path = msg.path?.length ? resolveBlockPath(data, msg.path) : null;
  return path?.length ? blockFieldAtPath(ctx, data, path, msg, fieldName) : blockFieldAtIndex(ctx, data, msg, fieldName);
}

function blockFieldAtPath(ctx: PreviewMessageContext, data: Record<string, unknown>, path: BlockPath, msg: EditMessage, fieldName: string): ClickedBlockField | null {
  const top = path[0];
  const last = path.at(-1);
  const b = blockAtPath(data, path);
  if (!top || !last || !b || b.ref !== null) return null;
  if (msg.blockType && b.blockType !== msg.blockType) return null;
  const def = ctx.types.find((t) => t.name === b.blockType)?.fields.find((f) => f.name === fieldName);
  if (!def) return null;
  const topAreaDef = ctx.type?.fields.find((f) => f.name === top.field && f.type === "contentArea");
  return { area: last.field, group: topAreaDef?.group ?? def.group, key: b.key, def, path };
}

function blockFieldAtIndex(ctx: PreviewMessageContext, data: Record<string, unknown>, msg: EditMessage, fieldName: string): ClickedBlockField | null {
  if (msg.blockIndex == null) return null;
  for (const areaDef of ctx.type?.fields ?? []) {
    if (areaDef.type !== "contentArea") continue;
    const b = blocksOf(data[areaDef.name])[msg.blockIndex];
    if (!b || b.ref !== null) continue;
    if (msg.blockType && b.blockType !== msg.blockType) continue;
    const def = ctx.types.find((t) => t.name === b.blockType)?.fields.find((f) => f.name === fieldName);
    if (def) return { area: areaDef.name, group: areaDef.group, key: b.key, def };
  }
  return null;
}

interface ClickedField {
  fieldName: string | null;
  def: FieldDef | undefined;
  blockField: ClickedBlockField | null;
}

function editClicked(ctx: PreviewMessageContext, mode: OpeMode, msg: EditMessage): void {
  const fieldName = typeof msg.field === "string" ? msg.field : null;
  const clicked: ClickedField = {
    fieldName,
    def: fieldName ? ctx.type?.fields.find((f) => f.name === fieldName) : undefined,
    blockField: fieldName ? clickedBlockField(ctx, msg, fieldName) : null,
  };
  // Field types that get an anchored on-page overlay in edit mode; structural
  // fields (contentArea/reference) genuinely want the sidebar's context, and
  // block clicks keep the classic focus flow too.
  const action = opeAction({
    mode,
    hasRect: Boolean(msg.rect),
    blockIndex: msg.blockIndex ?? null,
    fieldName,
    pageFieldType: clicked.def?.type,
    blockFieldType: clicked.blockField?.def.type,
  });
  postClickCaret(clicked, msg, action);

  if (action.kind === "stay") {
    if (action.hint === "form-only") {
      ctx.toast.toast({
        title: "Edited in the form",
        description: "This one is a block or a nested area — switch to Side by side or All properties to change it.",
        variant: "info",
      });
    }
    return;
  }
  if (action.kind === "overlay" && msg.rect) {
    openFieldOverlay(ctx, clicked, msg, action.target);
    return;
  }
  focusInForm(ctx, clicked, msg);
}

// Click-to-caret: the bridge reports where INSIDE the field the click
// landed (text snippet + offset). Long richtext/markdown fields use it to
// open at the clicked text, not the top. Mailbox: the target editor may
// mount later (OPE overlay / lazy TipTap chunk).
function postClickCaret({ fieldName, def, blockField }: ClickedField, msg: EditMessage, action: OpeAction): void {
  const caret = msg.caret;
  const caretType = (blockField?.def ?? def)?.type;
  if (!fieldName || (caretType !== "richtext" && caretType !== "markdown")) return;
  if (typeof caret?.snippet !== "string" || caret.snippet.length === 0) return;
  // The overlay's Field uses page-style `f-…` ids (the form is unmounted in
  // on-page mode, so they can't collide); the side-by-side block card's
  // editors are `bf-<key>-…`.
  const opensOverlay = action.kind === "overlay";
  const targetId = blockField && !opensOverlay ? `bf-${blockField.key}-${fieldName}` : `f-${fieldName}`;
  postCaret(targetId, { snippet: caret.snippet, offset: typeof caret.offset === "number" ? caret.offset : 0 });
}

function openFieldOverlay(ctx: PreviewMessageContext, { def, blockField }: ClickedField, msg: EditMessage, target: "page" | "block" | "name"): void {
  const { rect, click, blockIndex } = msg;
  const anchor = {
    rect,
    // Anchor the card at the click, not the element box — clamped inside.
    ox: click ? Math.max(0, click.x - rect.x) : 0,
    oy: click ? Math.max(0, click.y - rect.y) : rect.h,
  };
  if (target === "name") ctx.overlay.openOverlay({ field: "name", ...anchor });
  else if (target === "block" && blockField && blockIndex != null) {
    ctx.overlay.openOverlay({ field: blockField.def.name, block: { area: blockField.area, index: blockIndex }, path: blockField.path, ...anchor });
  } else if (def) ctx.overlay.openOverlay({ field: def.name, ...anchor });
}

function focusInForm(ctx: PreviewMessageContext, clicked: ClickedField, msg: EditMessage): void {
  const { def, blockField } = clicked;
  // Clicking a block's field in the preview OPENS that block's row before
  // focusing the field — the field only exists in the DOM while its row is
  // expanded, so without this the focus had nothing to land on.
  if (blockField) {
    ctx.showGroup(blockField.group);
    ctx.openBlock(blockField.path ?? [{ field: blockField.area, key: blockField.key }]);
  } else if (def) {
    ctx.showGroup(def.group);
  }
  const id = formElementId(clicked, msg.blockIndex);
  if (id) landOn(id, ctx.later);
}

function formElementId({ fieldName, blockField }: ClickedField, blockIndex: number | null): string | null {
  if (blockField) return `bf-${blockField.key}-${blockField.def.name}`;
  if (blockIndex != null) return `pb-block-${blockIndex}`;
  return fieldName ? `f-${fieldName}` : null;
}

function landOn(id: string, later: PreviewMessageContext["later"]): void {
  // Poll for the target: switching out of on-page mode REMOUNTS the form
  // panel, so a fixed delay raced the new DOM (clicking an empty content
  // area dropped to side-by-side but never scrolled to its block palette).
  let tries = 0;
  const land = () => {
    const el = document.getElementById(id);
    if (!el) {
      if (tries++ < 25) later(land, 40); // ~1s budget
      return;
    }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("pb-flash");
    later(() => el.classList.remove("pb-flash"), 1400);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.focus();
  };
  later(land, 40);
}
