import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { type ContentTypeDef, type FieldDef, isFormFieldType, partTypeNames } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { allowedBlockTypesFor } from "../../lib/area-add.js";
import { TypeIcon } from "../../lib/typeIcons.js";
import { SharedBlockPicker, type PickerBlock } from "../fields/SharedBlockPicker.js";

/**
 * The "＋ Add block" palette the preview's area chip opens (paperboy:add-block),
 * anchored where the chip was clicked. Same offering as the sidebar ContentArea
 * palette — one allow-list home (lib/area-add) and the same reuse picker — so
 * the on-page path can never offer a block the write chokepoint rejects.
 */
export function AddBlockCard({
  def,
  types,
  sharedBlocks,
  onAddInline,
  onAddShared,
  onClose,
}: {
  def: FieldDef;
  types: ContentTypeDef[];
  sharedBlocks: PickerBlock[];
  onAddInline: (blockType: string, label: string) => void;
  onAddShared: (documentId: string, blockType: string, label?: string) => void;
  onClose: () => void;
}) {
  const allowed = allowedBlockTypesFor(def, types);
  const nestedOnlyTypes = useMemo(() => partTypeNames(types), [types]);
  // Pages placeable as teasers — same source the sidebar picker uses.
  const pages = useQuery({ queryKey: ["pages"], queryFn: ({ signal }) => api.pages(signal) });
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const existingRef = useRef<HTMLButtonElement>(null);
  const closePicker = () => {
    setPicker(null);
    existingRef.current?.focus();
  };
  const isQuestionArea = allowed.length > 0 && allowed.every((t) => isFormFieldType(t.name));
  return (
    // min-h-0 all the way down, or the list refuses to shrink below its content
    // and the card grows past the pane the placement just sized it to. The list
    // scrolls; the header stays put (shrink-0) so "Add block · to <area>" and
    // the close button are always reachable.
    <div className="flex min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-semibold text-fg">{isQuestionArea ? "Add question" : "Add block"}</span>
        <span className="truncate text-xs text-muted">to {def.displayName || def.name}</span>
        <button className="ml-auto rounded p-1 text-muted hover:bg-line hover:text-fg" aria-label="Close" onClick={onClose}>✕</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {allowed.map((t) => (
          <button
            key={t.name}
            type="button"
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-fg hover:bg-canvas"
            onClick={() => onAddInline(t.name, t.displayName)}
          >
            <TypeIcon name={t.icon} fallback="blocks" width={15} height={15} className="shrink-0 text-muted" />
            {t.displayName}
          </button>
        ))}
        {allowed.length === 0 && (
          <p className="px-2 py-2 text-xs text-muted">This area only takes existing shared blocks.</p>
        )}
        <button
          ref={existingRef}
          type="button"
          className="mt-1 flex w-full items-center gap-2 rounded border-t border-line px-2 pb-1.5 pt-2 text-left text-xs font-medium text-accent-700 hover:bg-canvas"
          onClick={(e) => setPicker({ x: e.clientX, y: e.clientY })}
        >
          Existing block…
        </button>
      </div>
      {picker && (
        <SharedBlockPicker
          at={picker}
          allowedBlocks={def.allowedBlocks}
          nestedOnlyTypes={nestedOnlyTypes}
          sharedBlocks={sharedBlocks}
          pages={pages.data ?? []}
          onPick={(documentId, blockType) => {
            closePicker();
            onAddShared(documentId, blockType, sharedBlocks.find((b) => b.documentId === documentId)?.name);
          }}
          onClose={closePicker}
        />
      )}
    </div>
  );
}
