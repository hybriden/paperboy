import type { AreaBlock, DeliveryContent } from "@paperboycms/client";

export function standaloneAreaBlock(content: DeliveryContent): AreaBlock {
  return {
    blockType: content.type,
    display: "automatic",
    shared: true,
    content: {
      documentId: content.documentId,
      type: content.type,
      kind: content.kind,
      name: content.name,
      urlPath: content.urlPath ?? null,
      data: content.data,
      fieldTypes: content.fieldTypes,
      form: content.form,
    },
  };
}
