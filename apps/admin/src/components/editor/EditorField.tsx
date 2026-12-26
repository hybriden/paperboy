import type { BlockSummary, ContentTypeDef, FieldDef } from "@paperboy/shared";
import { type BlockPath, blocksOf } from "../../lib/block-path.js";
import { ContentArea } from "../fields/ContentArea.js";
import { FieldControl } from "../fields/FieldControl.js";
import { FieldError } from "../ui/field-error.js";

export function EditorField({
  field,
  value,
  onChange,
  disabled,
  types,
  sharedBlocks,
  error,
  openPath,
  onOpenPath,
  areaAction,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled: boolean;
  types: ContentTypeDef[];
  sharedBlocks: BlockSummary[];
  error?: string;
  /** Which block row is open, and how to change it — see useBlockPath. */
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
  /** A content area's header action: the A/B experiment entry or its badge. */
  areaAction?: React.ReactNode;
}) {
  const id = `f-${field.name}`;
  if (field.type === "contentArea") {
    return (
      <div>
        <div className="field-label flex items-center gap-2">
          {field.displayName}
          {field.delivery === "private" && <span className="rounded bg-line px-1 text-[10px] text-muted">private</span>}
          {areaAction}
        </div>
        <ContentArea
          field={field}
          value={blocksOf(value)}
          onChange={onChange}
          types={types}
          sharedBlocks={sharedBlocks}
          // Every other field branch threads this; contentArea didn't, so a
          // read-only user got a live palette and inputs whose every keystroke
          // autosaved into a 403.
          disabled={disabled}
          openPath={openPath}
          onOpenPath={onOpenPath}
        />
        <FieldError>{error}</FieldError>
      </div>
    );
  }
  return <FieldControl field={field} id={id} value={value} onChange={onChange} disabled={disabled} types={types} error={error} />;
}
