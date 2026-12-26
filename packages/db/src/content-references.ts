import { type BlockTypeResolver, type ContentTypeDef, MAX_INLINE_DEPTH, scalarToString } from "@paperboy/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { areaBlockOf, documentIdOf } from "./area-block.js";
import type { Database, Transaction } from "./client.js";
import { Errors } from "./errors.js";
import { isRecord } from "./narrow.js";
import { contentItem, contentReference, contentVersion } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";

export interface ReferencingDoc {
  documentId: string;
  name: string;
  type: string;
  kind: string;
  fields: string[];
}

export async function findReferencingDocuments(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<ReferencingDoc[]> {
  requirePermission(ctx, "content.read");
  const target = await db
    .select({ documentId: contentItem.documentId })
    .from(contentItem)
    .where(and(eq(contentItem.documentId, documentId), eq(contentItem.siteId, ctx.siteId), isNull(contentItem.deletedAt)))
    .limit(1);
  if (!target[0]) throw Errors.notFound("Content");

  const rows = await db
    .select({
      fromDocumentId: contentReference.fromDocumentId,
      fieldName: contentReference.fieldName,
      type: contentItem.type,
      kind: contentItem.kind,
      sectionId: contentItem.sectionId,
    })
    .from(contentReference)
    .innerJoin(contentItem, eq(contentItem.documentId, contentReference.fromDocumentId))
    .where(and(eq(contentReference.toDocumentId, documentId), eq(contentItem.siteId, ctx.siteId), isNull(contentItem.deletedAt)));

  const visible = rows.filter((r) => ctx.readSiteWide || ctx.sections.includes(r.sectionId ?? r.fromDocumentId));
  if (!visible.length) return [];

  const ids = [...new Set(visible.map((r) => r.fromDocumentId))];
  const names = await db
    .select({ documentId: contentVersion.documentId, name: contentVersion.name, status: contentVersion.status, isPub: contentVersion.isCurrentPublished })
    .from(contentVersion)
    .where(inArray(contentVersion.documentId, ids));
  const nameOf = new Map<string, string>();
  for (const n of names) {
    if (n.status !== "draft" && !n.isPub) continue;
    if (n.status === "draft" || !nameOf.has(n.documentId)) nameOf.set(n.documentId, n.name);
  }

  const byDoc = new Map<string, ReferencingDoc>();
  for (const r of visible) {
    const entry =
      byDoc.get(r.fromDocumentId) ??
      ({ documentId: r.fromDocumentId, name: nameOf.get(r.fromDocumentId) ?? r.fromDocumentId, type: r.type, kind: r.kind, fields: [] } satisfies ReferencingDoc);
    if (!entry.fields.includes(r.fieldName)) entry.fields.push(r.fieldName);
    byDoc.set(r.fromDocumentId, entry);
  }
  return [...byDoc.values()];
}

export async function rebuildReferences(
  tx: Transaction,
  documentId: string,
  loc: string,
  type: ContentTypeDef,
  data: Record<string, unknown>,
  blockTypes: BlockTypeResolver,
): Promise<void> {
  const refs: (typeof contentReference.$inferInsert)[] = [];
  const add = (toDocumentId: string, toType: string, fieldName: string) => {
    refs.push({ fromDocumentId: documentId, fromLocale: loc, toDocumentId, toType, fieldName });
  };

  const collect = (fields: ContentTypeDef["fields"], values: Record<string, unknown>, prefix: string, depth: number) => {
    for (const f of fields) {
      const v = values[f.name];
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      const target = f.type === "reference" || f.type === "link" ? documentIdOf(v) : null;
      if (target && f.type === "reference") add(target, isRecord(v) ? scalarToString(v.type) : "", path);
      if (target && f.type === "link") add(target, "", path);
      if (f.type === "contentArea" && Array.isArray(v)) {
        for (const block of v.map(areaBlockOf)) {
          if (block.ref) add(block.ref, block.blockType, path);
          if (depth <= 0 || !block.inline) continue;
          const blockDef = blockTypes(block.blockType);
          if (blockDef) collect(blockDef.fields, block.inline, path, depth - 1);
        }
      }
    }
  };
  collect(type.fields, data, "", MAX_INLINE_DEPTH);
  await tx
    .delete(contentReference)
    .where(and(eq(contentReference.fromDocumentId, documentId), eq(contentReference.fromLocale, loc)));
  if (refs.length) await tx.insert(contentReference).values(refs);
}
