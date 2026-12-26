import type { ContentDetail, ContentTypeDef, FieldDef } from "@paperboy/shared";
import { blockAtPath, type BlockPath, blocksOf, updateBlockAtPath } from "../../lib/block-path.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { OpenOverlay } from "./useOnPageEditing.js";

export type FieldTarget =
  | { kind: "name" }
  | { kind: "page"; def: FieldDef }
  | { kind: "block-path"; def: FieldDef; path: BlockPath }
  | { kind: "block-index"; def: FieldDef; area: string; index: number };

export function paletteArea(ope: OpenOverlay, type: ContentTypeDef, types: ContentTypeDef[], data: Record<string, unknown>): FieldDef | undefined {
  let container: ContentTypeDef | undefined = type;
  if (ope.path?.length) {
    const parentBlock = blockAtPath(data, ope.path);
    container = parentBlock ? types.find((t) => t.name === parentBlock.blockType) : undefined;
  }
  return container?.fields.find((f) => f.name === ope.field && f.type === "contentArea");
}

export function fieldTarget(ope: OpenOverlay, type: ContentTypeDef, types: ContentTypeDef[], data: Record<string, unknown>): FieldTarget | null {
  // "name" means the PAGE TITLE only when the overlay isn't scoped to
  // a block. A block may legitimately have its own field called
  // `name` — a hero rendering a person's name, say — and treating
  // that as the page title opened the wrong input, showing "Home"
  // where the editor expected "Hans Christian" (reported 2026-08-23).
  if (!ope.block) {
    if (ope.field === "name") return { kind: "name" };
    const def = type.fields.find((f) => f.name === ope.field);
    return def ? { kind: "page", def } : null;
  }
  // Overlay scoped to a field inside a block: the def comes from the
  // BLOCK's type and the value/commit path goes through the area array.
  const { area, index } = ope.block;
  const block = ope.path?.length ? blockAtPath(data, ope.path) : blocksOf(data[area])[index];
  if (!block || block.ref !== null) return null; // block removed/replaced meanwhile
  const def = types.find((t) => t.name === block.blockType)?.fields.find((f) => f.name === ope.field);
  if (!def) return null;
  return ope.path?.length ? { kind: "block-path", def, path: ope.path } : { kind: "block-index", def, area, index };
}

export function readTarget(target: FieldTarget, doc: ContentDetail): unknown {
  switch (target.kind) {
    case "name":
      return doc.name;
    case "page":
      return doc.data[target.def.name];
    case "block-path":
      return blockAtPath(doc.data, target.path)?.inline?.[target.def.name];
    case "block-index":
      return blocksOf(doc.data[target.area])[target.index]?.inline?.[target.def.name];
  }
}

export function commitTarget(target: FieldTarget, doc: DocumentForm, value: unknown): void {
  switch (target.kind) {
    case "name":
      if (typeof value !== "string") throw new Error("The name of a page must be text.");
      doc.patch((prev) => ({ ...prev, name: value }));
      return;
    case "page":
      doc.setField(target.def.name, value);
      return;
    case "block-path":
      doc.patch((prev) => ({
        ...prev,
        data: updateBlockAtPath(prev.data, target.path, (x) => ({ ...x, inline: { ...x.inline, [target.def.name]: value } })),
      }));
      return;
    case "block-index": {
      const blocks = blocksOf(doc.latest()?.data[target.area]);
      doc.setField(target.area, blocks.map((x, i) => (i === target.index ? { ...x, inline: { ...x.inline, [target.def.name]: value } } : x)));
    }
  }
}
