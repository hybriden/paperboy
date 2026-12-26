export type OpeMode = "edit" | "inspect";

export interface OpeClick {
  mode: OpeMode;
  hasRect: boolean;
  blockIndex: number | null;
  fieldName: string | null;
  pageFieldType?: string;
  blockFieldType?: string;
}

export type OpeAction =
  | { kind: "overlay"; target: "page" | "block" | "name" }
  | { kind: "stay"; hint?: "form-only" }
  | { kind: "sidebar" };

export const OPE_FIELD_TYPES: ReadonlySet<string> = new Set([
  "text",
  "markdown",
  "richtext",
  "boolean",
  "number",
  "datetime",
  "select",
  "link",
  "image",
]);

export function opeAction(click: OpeClick): OpeAction {
  if (click.mode !== "edit") return { kind: "sidebar" };
  if (!click.hasRect) return { kind: "stay" };

  if (click.blockIndex == null) {
    if (click.fieldName === "name") return { kind: "overlay", target: "name" };
    if (click.pageFieldType && OPE_FIELD_TYPES.has(click.pageFieldType)) {
      return { kind: "overlay", target: "page" };
    }
    return { kind: "stay" };
  }

  if (click.blockFieldType && OPE_FIELD_TYPES.has(click.blockFieldType)) {
    return { kind: "overlay", target: "block" };
  }
  return { kind: "stay", hint: "form-only" };
}
