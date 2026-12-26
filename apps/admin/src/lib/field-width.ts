import type { FieldDef } from "@paperboy/shared";

const SHORT = "max-w-[13rem]";
const MEDIUM = "max-w-[26rem]";
const FULL = "";

export function fieldWidthClass(field: FieldDef): string {
  switch (field.type) {
    case "datetime":
    case "number":
      return SHORT;
    case "select":
      return field.multiple ? FULL : MEDIUM;
    case "reference":
      return MEDIUM;
    case "text": {
      const max = field.validation?.maxLength;
      if (max && max <= 40) return SHORT;
      return MEDIUM;
    }
    default:
      return FULL;
  }
}
