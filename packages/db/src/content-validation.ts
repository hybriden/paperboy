import {
  type BlockTypeResolver,
  coerceData,
  type ContentTypeDef,
  dataSchemaFor,
  detectContentLanguage,
  expectedLanguageForLocale,
  type FieldDef,
  fieldFormatHint,
  generalBlockTypes,
  isFormType,
  MAX_INLINE_DEPTH,
  tiptapToPlainText,
} from "@paperboy/shared";
import { inArray } from "drizzle-orm";
import { type AreaBlock, areaBlockOf, documentIdOf } from "./area-block.js";
import type { Database } from "./client.js";
import { localeCodes } from "./content-locales.js";
import { typeNotFound } from "./content-type-store.js";
import { Errors } from "./errors.js";
import { must } from "./narrow.js";
import { contentItem } from "./schema.js";
import type { AccessContext } from "./scope.js";
import { currentContentTypes, visibleIn } from "./type-cache.js";

export function failedFields(err: { issues?: Array<{ path: readonly PropertyKey[] }> }): string[] {
  const names = (err.issues ?? [])
    .map((i) => i.path.find((p) => typeof p === "string"))
    .filter((p): p is string => typeof p === "string");
  return [...new Set(names)];
}

export function formatValidation(err: { issues?: Array<{ path: readonly PropertyKey[]; message: string }> }): string {
  const issues = err.issues ?? [];
  if (!issues.length) return "Some fields are invalid";
  return issues
    .slice(0, 6)
    .map((i) => {
      const field = i.path.filter((p) => typeof p === "string").join(".") || "value";
      const msg = i.message === "Required" ? "is required" : i.message;
      return `${field}: ${msg}`;
    })
    .join("; ");
}

function formatDataValidation(
  err: { issues?: Array<{ path: readonly PropertyKey[]; message: string }> },
  type: ContentTypeDef,
): string {
  const issues = err.issues ?? [];
  if (!issues.length) return "Some fields are invalid";
  const lines = issues
    .slice(0, 6)
    .map((i) => {
      const path = i.path.filter((p) => typeof p === "string");
      const field = path.join(".") || "value";
      const base = i.message === "Required" ? "is required" : i.message;
      const def = type.fields.find((f) => f.name === path[0]);
      if (!def) return `${field}: ${base}`;
      const { format, example } = fieldFormatHint(def);
      return `${field}: ${base} — '${def.name}' is a ${def.type} field; send ${format} (example: ${JSON.stringify(example)})`;
    })
    .join("; ");
  const longContentGotObject = issues.some((i) => {
    const def = type.fields.find((f) => f.name === i.path.find((p) => typeof p === "string"));
    return (
      def != null &&
      (def.type === "text" || def.type === "markdown" || def.type === "richtext") &&
      /received object/i.test(i.message)
    );
  });
  return longContentGotObject
    ? `${lines}. If you SENT a string and it arrived as an object/{}, your client mangled the nested value in transit — write long text with set_field {documentId, field, value} (a flat top-level string survives serialization).`
    : lines;
}

// Why: Unknown keys that are already stored pass, or a field removed from the type would block every later save.
function assertKnownKeys(type: ContentTypeDef, data: Record<string, unknown>, stored: Record<string, unknown>): void {
  const names = type.fields.map((f) => f.name);
  const unknown = Object.keys(data).filter((k) => !names.includes(k) && !(k in stored));
  if (!unknown.length) return;
  const hints = unknown.map((k) => {
    const near = names.find((n) => editDistance(k.toLowerCase(), n.toLowerCase()) <= 2);
    return `'${k}' is not a field of ${type.name}${near ? ` (did you mean '${near}'?)` : ""}`;
  });
  throw Errors.validation(`${hints.join("; ")}. Fields: ${names.join(", ")}.`, unknown);
}

const cell = (row: number[], j: number): number => must(row[j], "an edit-distance cell");

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(cell(prev, j) + 1, cell(row, j - 1) + 1, cell(prev, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return cell(prev, b.length);
}

interface TypeRegistry {
  known: Map<string, { kind: string; nestedOnly: boolean; def: ContentTypeDef }>;
  placeable: string[];
  installed: string[];
  blockTypes: BlockTypeResolver;
}

export async function loadTypeRegistry(db: Database, siteId: string): Promise<TypeRegistry> {
  const rows = visibleIn(await currentContentTypes(db), siteId);
  const known = new Map<string, { kind: string; nestedOnly: boolean; def: ContentTypeDef }>();
  for (const r of rows) known.set(r.name, { kind: r.kind, nestedOnly: r.def.nestedOnly === true, def: r.def });
  const typed = [...known].map(([name, e]) => ({ name, kind: e.kind, nestedOnly: e.nestedOnly }));
  const general = new Set(generalBlockTypes(typed).map((t) => t.name));
  return {
    known,
    placeable: typed.filter((t) => t.kind === "page" || general.has(t.name)).map((t) => t.name),
    installed: rows.map((r) => r.name),
    blockTypes: (name) => known.get(name)?.def,
  };
}

export function requireType(reg: TypeRegistry, name: string): ContentTypeDef {
  const def = reg.known.get(name)?.def;
  if (!def) throw typeNotFound(name, reg.installed);
  return def;
}

type TargetRow = { documentId: string; siteId: string; type: string; kind: string; deletedAt: Date | null };

function collectTargetIds(type: ContentTypeDef, data: Record<string, unknown>, reg: TypeRegistry, depth: number, out: Set<string>): void {
  for (const f of type.fields) {
    const v = data[f.name];
    if (v === null || v === undefined) continue;
    if (f.type === "reference") {
      const id = documentIdOf(v);
      if (id) out.add(id);
    }
    if (f.type === "contentArea" && Array.isArray(v)) {
      for (const b of v.map(areaBlockOf)) {
        if (b.ref) out.add(b.ref);
        const entry = reg.known.get(b.blockType);
        if (entry && depth < MAX_INLINE_DEPTH && b.inline) collectTargetIds(entry.def, b.inline, reg, depth + 1, out);
      }
    }
  }
}

function resolveTarget(targets: Map<string, TargetRow>, siteId: string, id: string, subject: string): TargetRow {
  const target = targets.get(id);
  if (!target || target.siteId !== siteId) {
    throw Errors.validation(
      `${subject} references "${id}", which does not exist in this site — it would deliver nothing. ` +
        `Reference the documentId of an existing document in this site, or clear it.`,
    );
  }
  if (target.deletedAt) {
    throw Errors.validation(`${subject} references "${id}", which is in the trash. Restore it first, or reference another document.`);
  }
  return target;
}

interface PlacementScope {
  reg: TypeRegistry;
  targets: Map<string, TargetRow>;
  siteId: string;
}

function assertInstalledOptions(f: FieldDef, v: unknown, reg: TypeRegistry): void {
  const values: unknown[] = Array.isArray(v) ? v : [v];
  for (const val of values) {
    if (typeof val === "string" && !reg.installed.includes(val)) {
      throw Errors.validation(
        `Field "${f.name}" must be an installed content type, but "${val}" does not exist. ` +
          `Available: ${reg.installed.join(", ")}. (Create that content type first, or pick one of these.)`,
      );
    }
  }
}

function assertReferenceAllowed(f: FieldDef, v: unknown, scope: PlacementScope, at: string): void {
  const id = documentIdOf(v);
  if (!id) return;
  const target = resolveTarget(scope.targets, scope.siteId, id, `${at}Field "${f.name}"`);
  if (f.allowedTypes.length && !f.allowedTypes.includes(target.type)) {
    throw Errors.validation(`${at}Field "${f.name}" does not allow references to "${target.type}"`);
  }
}

function assertBlockTypeAllowed(type: ContentTypeDef, f: FieldDef, bt: string, reg: TypeRegistry, at: string): ContentTypeDef {
  // Why: Refused even when any block is allowed: an unknown type used to save, publish and then deliver a blank block.
  const entry = reg.known.get(bt);
  if (!entry) {
    throw Errors.validation(
      `${at}Content area "${f.name}" got blockType "${bt}", which is not an installed content type — ` +
        `its inline data would be silently dropped at delivery. Available: ${reg.placeable.join(", ")}. ` +
        `(Create that block type first, or use one of these.)`,
    );
  }

  if (f.allowedBlocks.length && !f.allowedBlocks.includes(bt) && entry.kind !== "page") {
    throw Errors.validation(`${at}Content area "${f.name}" does not allow block "${bt}"`);
  }

  if (!f.allowedBlocks.length && entry.nestedOnly) {
    throw Errors.validation(
      `${at}Content area "${f.name}" does not accept "${bt}": it is a PART, only used inside another type ` +
        `(its own parent lists it in that area's allowed blocks). This area allows any GENERAL block. ` +
        `Place it inside the type it belongs to, or — if you really mean it here — add "${bt}" to ` +
        `this area's allowedBlocks on content type "${type.name}".`,
    );
  }
  return entry.def;
}

function assertSharedBlockTarget(ref: string, bt: string, scope: PlacementScope, subject: string): void {
  const target = resolveTarget(scope.targets, scope.siteId, ref, subject);
  if (target.kind !== "block" && target.kind !== "page") {
    throw Errors.validation(
      `${subject} references "${ref}", which is a ${target.kind} ("${target.type}") — only shared blocks and pages can be placed in a content area.`,
    );
  }
  if (target.type !== bt) {
    throw Errors.validation(
      `${subject} says blockType "${bt}", but "${ref}" is a "${target.type}". Set blockType to "${target.type}" — or reference a ${bt}.`,
    );
  }
}

function assertInlineAllowed(bt: string, depth: number, subject: string, here: string): void {
  if (isFormType(bt)) {
    throw Errors.validation(
      `${subject} holds an INLINE Form. A Form must be placed as a SHARED block — ` +
        `submissions are posted against its documentId, which an inline block does not have. Create the Form under ` +
        `Blocks and reference it here: {"blockType":"Form","ref":"<the Form's documentId>","inline":null}.`,
    );
  }
  if (depth >= MAX_INLINE_DEPTH) {
    // Why: Coercion and validation stop at this depth, so anything deeper would be stored unchecked.
    throw Errors.validation(
      `Content areas nest at most ${MAX_INLINE_DEPTH} levels deep, and ${here} is level ${depth + 1}, so its ` +
        `payload cannot be checked. Flatten the structure — nothing renders content nested this far.`,
    );
  }
}

// Why: Must check every level: the schema layer lets unknown block types through because it relies on this guard.
function assertPlacement(type: ContentTypeDef, data: Record<string, unknown>, scope: PlacementScope, where: string, depth: number): void {
  const at = depth === 0 ? "" : `In ${where}: `;
  for (const f of type.fields) {
    const v = data[f.name];
    if (v === null || v === undefined) continue;

    if (f.optionsFromContentTypes) assertInstalledOptions(f, v, scope.reg);
    if (f.type === "reference") assertReferenceAllowed(f, v, scope, at);
    if (f.type === "contentArea" && Array.isArray(v)) {
      for (const [i, b] of v.map(areaBlockOf).entries()) assertBlockPlacement(type, f, i, b, scope, where, depth);
    }
  }
}

function assertBlockPlacement(type: ContentTypeDef, f: FieldDef, i: number, b: AreaBlock, scope: PlacementScope, where: string, depth: number): void {
  const bt = b.blockType;
  if (!bt) return;
  const at = depth === 0 ? "" : `In ${where}: `;
  const here = `${where} -> "${f.name}"[${i}] (${bt})`;
  const subject = `${at}Content area "${f.name}"[${i}]`;
  const def = assertBlockTypeAllowed(type, f, bt, scope.reg, at);
  if (b.ref) assertSharedBlockTarget(b.ref, bt, scope, subject);
  if (!b.inline) return;
  assertInlineAllowed(bt, depth, subject, here);
  assertPlacement(def, b.inline, scope, here, depth + 1);
}

export async function assertAllowedTypes(db: Database, type: ContentTypeDef, data: Record<string, unknown>, siteId: string, reg: TypeRegistry): Promise<void> {
  const ids = new Set<string>();
  collectTargetIds(type, data, reg, 0, ids);
  const targets = new Map<string, TargetRow>();
  if (ids.size > 0) {
    const rows = await db
      .select({ documentId: contentItem.documentId, siteId: contentItem.siteId, type: contentItem.type, kind: contentItem.kind, deletedAt: contentItem.deletedAt })
      .from(contentItem)
      .where(inArray(contentItem.documentId, [...ids]));
    for (const r of rows) targets.set(r.documentId, r);
  }
  assertPlacement(type, data, { reg, targets, siteId }, `content type "${type.name}"`, 0);
}

export async function prepareAreaBlocks(db: Database, typeName: string, siteId: string, loc: string, area: string, blocks: unknown): Promise<unknown[]> {
  const reg = await loadTypeRegistry(db, siteId);
  const type = requireType(reg, typeName);
  const areas = type.fields.filter((f) => f.type === "contentArea").map((f) => f.name);
  if (!areas.includes(area)) {
    throw Errors.validation(`'${area}' is not a content area of ${type.name}. ${areas.length ? `Its content areas: ${areas.join(", ")}.` : "It has no content areas."}`, ["area"]);
  }
  const data = coerceData(type, { [area]: blocks }, loc, reg.blockTypes, await localeCodes(db));
  const parsed = dataSchemaFor(type, false, reg.blockTypes).safeParse(data);
  if (!parsed.success) throw Errors.validation(formatDataValidation(parsed.error, type), failedFields(parsed.error));
  await assertAllowedTypes(db, type, data, siteId, reg);
  const coerced = data[area];
  const prepared: unknown[] = Array.isArray(coerced) ? coerced : [];
  return prepared;
}

// Why: Must run before a transaction opens: its lookups would borrow a second pool connection from inside one.
export async function prepareDraftData(
  db: Database,
  ctx: AccessContext,
  type: ContentTypeDef,
  reg: TypeRegistry,
  siteId: string,
  loc: string,
  raw: Record<string, unknown>,
  allowLanguageMismatch?: boolean,
  stored: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  assertKnownKeys(type, raw, stored);
  const data = coerceData(type, raw, loc, reg.blockTypes, await localeCodes(db));

  const parsed = dataSchemaFor(type, false, reg.blockTypes).safeParse(data);
  if (!parsed.success) throw Errors.validation(formatDataValidation(parsed.error, type), failedFields(parsed.error));
  await assertAllowedTypes(db, type, data, siteId, reg);

  if ((ctx.via === "mcp" || ctx.via === "agent") && !allowLanguageMismatch) {
    const mm = branchLanguageMismatch(type, data, loc);
    if (mm) {
      throw Errors.validation(
        `The text you're writing is ${mm.detected === "nb" ? "Norwegian (nb)" : "English (en)"}, but locale '${loc}' is the ${mm.expected === "nb" ? "Norwegian (nb)" : "English (en)"} branch — ` +
          `agent writes must match the branch language so content doesn't land on the wrong site. ` +
          `Write this into the '${mm.detected}' branch instead: pass locale: "${mm.detected}" to create_content / update_content / set_field (create the document in '${mm.detected}' first if it doesn't exist yet). ` +
          `If writing ${mm.detected} text into '${loc}' is INTENDED, repeat with allowLanguageMismatch: true.`,
      );
    }
  }
  return data;
}

export function branchLanguageMismatch(
  type: ContentTypeDef,
  data: Record<string, unknown>,
  loc: string,
): { detected: "en" | "nb"; expected: "en" | "nb" } | null {
  const expected = expectedLanguageForLocale(loc);
  if (!expected) return null;
  const parts: string[] = [];
  for (const f of type.fields) {
    if (!f.localized) continue;
    const v = data[f.name];
    if (f.type === "text" || f.type === "markdown") {
      if (typeof v === "string") parts.push(v);
    } else if (f.type === "richtext" && v && typeof v === "object") {
      const t = tiptapToPlainText(v);
      if (t) parts.push(t);
    }
  }
  const detected = detectContentLanguage(parts.join("\n\n"));
  if (detected === "unknown" || expected === "unknown" || detected === expected) return null;
  return { detected: detected, expected: expected };
}
