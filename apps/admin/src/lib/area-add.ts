import { generalBlockTypes, isFormType, type ContentTypeDef, type FieldDef } from "@paperboy/shared";

// Why: Submissions post against a documentId only a shared block has, so an inline Form is dead and is never offered here.
export function allowedBlockTypesFor(field: FieldDef, types: ContentTypeDef[]): ContentTypeDef[] {
  const allowed = field.allowedBlocks.length
    ? field.allowedBlocks.flatMap((name) => types.find((t) => t.name === name) ?? [])
    : generalBlockTypes(types);
  return allowed.filter((t) => !isFormType(t.name));
}
