import { asc, eq } from "drizzle-orm";
import {
  BUILTIN_TYPE_TEMPLATE_NAMES,
  BUILTIN_TYPE_TEMPLATES,
  ContentTypeDef,
  parseStoredContentTypeDef,
  toStoredDefinition,
} from "@paperboy/shared";
import type { Database, Queryable } from "./client.js";
import { AppError, Errors } from "./errors.js";
import { must } from "./narrow.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { contentType, typeTemplate } from "./schema.js";
import { applyContentTypeUpdate, createContentType, getContentType } from "./content.js";
import { announceDeliveryChange } from "./webhooks.js";

function mergeWithBuiltins(stored: ContentTypeDef[]): ContentTypeDef[] {
  const storedNames = new Set(stored.map((t) => t.name));
  const builtins = BUILTIN_TYPE_TEMPLATES.filter((t) => !storedNames.has(t.name)).map((t) =>
    parseStoredContentTypeDef(t),
  );
  return [...stored, ...builtins].sort((a, b) => {
    if (a.name === b.name) return 0;
    return a.name < b.name ? -1 : 1;
  });
}

export async function listTypeTemplates(db: Queryable): Promise<ContentTypeDef[]> {
  const rows = await db.select().from(typeTemplate).orderBy(asc(typeTemplate.name));
  return mergeWithBuiltins(rows.map((r) => parseStoredContentTypeDef(r.definition)));
}

export async function getTypeTemplate(db: Queryable, name: string): Promise<ContentTypeDef> {
  const rows = await db.select().from(typeTemplate).where(eq(typeTemplate.name, name)).limit(1);
  if (rows[0]) return parseStoredContentTypeDef(rows[0].definition);
  const builtin = BUILTIN_TYPE_TEMPLATES.find((t) => t.name === name);
  if (builtin) return parseStoredContentTypeDef(builtin);
  const all = (await listTypeTemplates(db)).map((t) => t.name);
  throw Errors.notFound(`Type template '${name}' (available: ${all.length ? all.join(", ") : "none"})`);
}

export async function createTypeTemplate(
  db: Database,
  ctx: AccessContext,
  def: ContentTypeDef,
): Promise<ContentTypeDef> {
  requirePermission(ctx, "contenttype.manage");
  if (BUILTIN_TYPE_TEMPLATE_NAMES.has(def.name)) {
    throw Errors.conflict(
      `'${def.name}' is a built-in template (read-only, ships with every instance). ` +
        `Save yours under a different name (e.g. '${def.name}Custom'), or instantiate the built-in directly.`,
    );
  }
  const existing = await db.select().from(typeTemplate).where(eq(typeTemplate.name, def.name)).limit(1);
  if (existing[0]) throw Errors.conflict(`Type template '${def.name}' already exists`);
  const stored = toStoredDefinition(def);
  await db.insert(typeTemplate).values({
    name: stored.name,
    displayName: stored.displayName,
    kind: stored.kind,
    description: stored.description,
    icon: stored.icon,
    definition: stored,
  });
  return parseStoredContentTypeDef(stored);
}

export async function updateTypeTemplate(
  db: Database,
  ctx: AccessContext,
  name: string,
  def: ContentTypeDef,
): Promise<{ next: ContentTypeDef; prev: ContentTypeDef }> {
  requirePermission(ctx, "contenttype.manage");
  if (def.name !== name) throw Errors.badRequest("Type template name is immutable");
  const rows = await db.select().from(typeTemplate).where(eq(typeTemplate.name, name)).limit(1);
  if (!rows[0]) {
    if (BUILTIN_TYPE_TEMPLATE_NAMES.has(name)) {
      throw Errors.conflict(
        `'${name}' is a built-in template and read-only. Create your own copy under a new name instead ` +
          `(same definition, different name), then edit that.`,
      );
    }
    throw Errors.notFound(`Type template '${name}'`);
  }
  const prev = parseStoredContentTypeDef(rows[0].definition);
  if (def.kind !== prev.kind) throw Errors.conflict("Template kind is immutable");
  const stored = toStoredDefinition(def);
  await db
    .update(typeTemplate)
    .set({ displayName: stored.displayName, description: stored.description, icon: stored.icon, definition: stored })
    .where(eq(typeTemplate.name, name));
  return { next: parseStoredContentTypeDef(stored), prev };
}

export async function deleteTypeTemplate(db: Database, ctx: AccessContext, name: string): Promise<void> {
  requirePermission(ctx, "contenttype.manage");
  const rows = await db.select().from(typeTemplate).where(eq(typeTemplate.name, name)).limit(1);
  if (!rows[0]) {
    if (BUILTIN_TYPE_TEMPLATE_NAMES.has(name)) {
      throw Errors.conflict(`'${name}' is a built-in template and can't be deleted — it ships with the product.`);
    }
    throw Errors.notFound(`Type template '${name}'`);
  }
  await db.delete(typeTemplate).where(eq(typeTemplate.name, name));
}

export interface InstantiateResult {
  type: ContentTypeDef;
  name: string;
  action: "created" | "updated";
  blocks?: { created: string[]; existing: string[]; missing: string[] };
}

export interface InstantiateOptions {
  updateExisting?: boolean;
  asName?: string;
  withBlocks?: boolean;
}

export async function instantiateTypeTemplate(
  db: Database,
  ctx: AccessContext,
  templateName: string,
  opts: InstantiateOptions = {},
): Promise<InstantiateResult> {
  requirePermission(ctx, "contenttype.manage");
  const template = await getTypeTemplate(db, templateName);
  let def = template;
  if (opts.asName && opts.asName !== template.name) {
    def = ContentTypeDefOrReject({ ...template, name: opts.asName }, templateName);
  }
  const instantiated = await db.transaction(async (tx) => {
    const existing = await tx.select({ id: contentType.id }).from(contentType).where(eq(contentType.name, def.name)).limit(1);
    let result: InstantiateResult;
    if (existing[0]) {
      if (!opts.updateExisting) {
        throw Errors.conflict(
          `Content type '${def.name}' already exists — refusing to overwrite it implicitly. ` +
            `Pass updateExisting: true to re-apply template '${templateName}' onto it ` +
            `(kind must match, existing content is not migrated), or asName to create a type with a different name.`,
        );
      }
      const { next } = await applyContentTypeUpdate(tx, ctx, def.name, def);
      result = { type: next, name: def.name, action: "updated" };
    } else {
      const created = await createContentType(tx, ctx, def);
      result = { type: created, name: def.name, action: "created" };
    }
    if (opts.withBlocks) result.blocks = await instantiateReferencedBlocks(tx, ctx, def);
    return result;
  });
  if (instantiated.action === "updated") announceDeliveryChange(db, null, "content-type");
  return instantiated;
}

function referencedBlockNames(def: ContentTypeDef): string[] {
  const names = new Set<string>();
  for (const f of def.fields) {
    if (f.type !== "contentArea") continue;
    for (const b of f.allowedBlocks) names.add(b);
  }
  return [...names];
}

async function instantiateReferencedBlocks(
  db: Queryable,
  ctx: AccessContext,
  def: ContentTypeDef,
): Promise<{ created: string[]; existing: string[]; missing: string[] }> {
  const created: string[] = [];
  const existing: string[] = [];
  const missing: string[] = [];
  const queue = referencedBlockNames(def);
  const seen = new Set<string>([def.name, ...queue]);
  const enqueue = (names: string[]) => {
    for (const sub of names) {
      if (!seen.has(sub)) {
        seen.add(sub);
        queue.push(sub);
      }
    }
  };
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const already = await db.select({ id: contentType.id }).from(contentType).where(eq(contentType.name, name)).limit(1);
    if (already[0]) {
      existing.push(name);
      enqueue(referencedBlockNames(await getContentType(db, name)));
      continue;
    }
    let tpl: ContentTypeDef;
    try {
      tpl = await getTypeTemplate(db, name);
    } catch (err) {
      if (!(err instanceof AppError && err.status === 404)) throw err;
      missing.push(name);
      continue;
    }
    if (tpl.kind !== "block") {
      missing.push(name);
      continue;
    }
    await createContentType(db, ctx, tpl);
    created.push(name);
    enqueue(referencedBlockNames(tpl));
  }
  return { created, existing, missing };
}

export async function exportTypeTemplates(db: Database, names?: string[]): Promise<ContentTypeDef[]> {
  const all = await listTypeTemplates(db);
  if (!names || names.length === 0) return all;
  const byName = new Map(all.map((t) => [t.name, t]));
  const unknown = names.filter((n) => !byName.has(n));
  if (unknown.length) {
    throw Errors.notFound(
      `Type template(s) ${unknown.join(", ")} (available: ${all.map((t) => t.name).join(", ")})`,
    );
  }
  return names.map((n) => must(byName.get(n), `type template '${n}'`));
}

export interface ImportResult {
  created: string[];
  updated: string[];
  skipped: { name: string; reason: string }[];
}

export async function importTypeTemplates(
  db: Database,
  ctx: AccessContext,
  templates: ContentTypeDef[],
  overwrite = false,
): Promise<ImportResult> {
  requirePermission(ctx, "contenttype.manage");
  const result: ImportResult = { created: [], updated: [], skipped: [] };
  for (const def of templates) {
    if (BUILTIN_TYPE_TEMPLATE_NAMES.has(def.name)) {
      result.skipped.push({ name: def.name, reason: "built-in template (read-only) — it already ships with every instance" });
      continue;
    }
    try {
      const rows = await db.select({ id: typeTemplate.id }).from(typeTemplate).where(eq(typeTemplate.name, def.name)).limit(1);
      if (rows[0]) {
        if (!overwrite) {
          result.skipped.push({ name: def.name, reason: "already exists — pass overwrite: true to update it from the import" });
          continue;
        }
        await updateTypeTemplate(db, ctx, def.name, def);
        result.updated.push(def.name);
      } else {
        await createTypeTemplate(db, ctx, def);
        result.created.push(def.name);
      }
    } catch (e) {
      result.skipped.push({ name: def.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}

function ContentTypeDefOrReject(def: unknown, templateName: string): ContentTypeDef {
  try {
    return toStoredDefinition(ContentTypeDef.parse(def));
  } catch (e) {
    throw Errors.badRequest(
      `asName is not a valid content type name for template '${templateName}' — ` +
        `must match ^[A-Z][a-zA-Z0-9]*$ (PascalCase, no spaces). Example: "CaseStudy" (underlying: ${e instanceof Error ? e.message : String(e)})`,
    );
  }
}
