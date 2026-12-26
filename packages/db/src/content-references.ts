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

/**
 * "Used on": the documents that reference `documentId` — via a reference field
 * or a shared-block slot in a contentArea — read from the maintained
 * content_reference index (kept in sync on every save). Site-partitioned and
 * section-scoped exactly like getTree, so a cross-site or out-of-scope referrer
 * is never revealed.
 */
export async function findReferencingDocuments(
  db: Database,
  ctx: AccessContext,
  documentId: string,
): Promise<ReferencingDoc[]> {
  requirePermission(ctx, "content.read");
  // Partition: the target must live in the active site (else not-found, like every other read).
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

  // Section scope: authors only see referrers inside their sections (mirrors getTree).
  const visible = rows.filter((r) => ctx.readSiteWide || ctx.sections.includes(r.sectionId ?? r.fromDocumentId));
  if (!visible.length) return [];

  // Display names from the current version — prefer the draft, else the published.
  const ids = [...new Set(visible.map((r) => r.fromDocumentId))];
  const names = await db
    .select({ documentId: contentVersion.documentId, name: contentVersion.name, status: contentVersion.status, isPub: contentVersion.isCurrentPublished })
    .from(contentVersion)
    .where(inArray(contentVersion.documentId, ids));
  const nameOf = new Map<string, string>();
  for (const n of names) {
    if (n.status !== "draft" && !n.isPub) continue; // skip history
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

/** Persists the outgoing references of a (document, locale) data blob, in the
 *  same transaction as the version write it indexes. */
export async function rebuildReferences(
  tx: Transaction,
  documentId: string,
  loc: string,
  type: ContentTypeDef,
  data: Record<string, unknown>,
  blockTypes: BlockTypeResolver,
): Promise<void> {
  // Collected first, THEN delete+insert in the caller's transaction: a crash
  // between the delete and the insert would otherwise leave the document with
  // zero outgoing references and nothing to rebuild them — and
  // findReferencingDocuments (what an editor consults before deleting a page)
  // reads exactly this table.
  const refs: (typeof contentReference.$inferInsert)[] = [];
  const add = (toDocumentId: string, toType: string, fieldName: string) => {
    refs.push({ fromDocumentId: documentId, fromLocale: loc, toDocumentId, toType, fieldName });
  };

  /**
   * Collect the outgoing references of one field set. Recurses into a content
   * area's INLINE block data, because a block's own reference and link fields
   * point at content just as much as a top-level field does — the front page's
   * hero CTA is an inline block, so tracking only the top level would miss the
   * links that matter most. Walks the same MAX_INLINE_DEPTH levels as coercion,
   * schema validation and the placement guard, so every link a document can
   * legally hold is tracked.
   */
  const collect = (fields: ContentTypeDef["fields"], values: Record<string, unknown>, prefix: string, depth: number) => {
    for (const f of fields) {
      const v = values[f.name];
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      const target = f.type === "reference" || f.type === "link" ? documentIdOf(v) : null;
      if (target && f.type === "reference") add(target, isRecord(v) ? scalarToString(v.type) : "", path);
      // An INTERNAL link is a reference: that is the whole point of storing the
      // documentId instead of a path. Recording it here is what makes link
      // integrity possible — which pages link here, and what breaks if this one
      // is deleted or unpublished.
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
