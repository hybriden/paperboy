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
  openPath?: BlockPath;
  onOpenPath?: (next: BlockPath) => void;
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
