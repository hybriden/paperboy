import type { BlockInstance } from "@paperboy/shared";
import { insertBlockAt } from "../../lib/block-drop.js";
import { type BlockPath, blocksOf, updateBlockAtPath } from "../../lib/block-path.js";
import type { DocumentForm } from "./useDocumentForm.js";

export function insertBlock(
  doc: Pick<DocumentForm, "latest" | "patch" | "setField">,
  target: { field: string; path?: BlockPath | null; index?: number | null },
  block: BlockInstance,
): void {
  const { field, path, index } = target;
  if (!path?.length) {
    doc.setField(field, insertBlockAt(blocksOf(doc.latest()?.data[field]), block, index));
    return;
  }
  doc.patch((prev) => ({
    ...prev,
    data: updateBlockAtPath(prev.data, path, (b) => ({
      ...b,
      inline: { ...b.inline, [field]: insertBlockAt(blocksOf(b.inline?.[field]), block, index) },
    })),
  }));
}
