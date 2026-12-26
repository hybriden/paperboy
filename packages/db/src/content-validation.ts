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

/* ------------------------------ update/save ------------------------------- */

/** The top-level content fields a Zod parse error refers to (deduped, in order),
 *  so the API can hand them to the admin for inline display. */
export function failedFields(err: { issues?: Array<{ path: readonly PropertyKey[] }> }): string[] {
  const names = (err.issues ?? [])
    .map((i) => i.path.find((p) => typeof p === "string"))
    .filter((p): p is string => typeof p === "string");
  return [...new Set(names)];
}

/** Turn a Zod parse error into a concise, human message naming the field(s). */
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

/**
 * Like formatValidation, but appends each failing field's expected JSON shape
 * and an example — so a caller (notably an MCP agent) can self-correct rather
 * than guess. e.g. `intro: Expected string, received object — 'intro' is a text
 * field; send a plain string (example: "Some text")`.
 */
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
  // Steer to the transport-safe tool (rule 4): when a long-content field got an
  // OBJECT, the most common real cause is the CLIENT mangling a long nested
  // string to {} in transit (a 2026-06-05 agent retried that 9 times — it could
  // never learn the content was destroyed before it reached us). A flat
  // top-level string parameter survives.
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

/**
 * #79: refuse a top-level key the type doesn't declare (`titel` persisted with
 * 200 and was never delivered). A key already stored (a removed field, an old
 * row) rides along, so it never blocks an unrelated edit or the admin's full save.
 */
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

/** Levenshtein distance, for the "did you mean" hint above. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(cell(prev, j) + 1, cell(row, j - 1) + 1, cell(prev, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return cell(prev, b.length);
}

/**
 * Every content type installed, read ONCE per write: the walks below visit
 * every level of a document, and coercion, validation and the reference
 * rebuild all need the same lookup. `blockTypes` is the sync resolver those
 * chokepoints take (coerceData lives in packages/shared and cannot query).
 */
interface TypeRegistry {
  known: Map<string, { kind: string; nestedOnly: boolean; def: ContentTypeDef }>;
  /** Names a content area can legally hold, for the self-teaching refusal. */
  placeable: string[];
  /** Every installed name, for `optionsFromContentTypes` fields. */
  installed: string[];
  blockTypes: BlockTypeResolver;
}

/** The types a write in `siteId` may use: the shared ones plus that site's own,
 *  so a type bound to another site is refused like an unknown one (#159). */
export async function loadTypeRegistry(db: Database, siteId: string): Promise<TypeRegistry> {
  // Parsed once per process and re-read only when a row changes (type-cache.ts).
  const rows = visibleIn(await currentContentTypes(db), siteId);
  const known = new Map<string, { kind: string; nestedOnly: boolean; def: ContentTypeDef }>();
  for (const r of rows) known.set(r.name, { kind: r.kind, nestedOnly: r.def.nestedOnly === true, def: r.def });
  // The hint lists what an area with no allow-list actually accepts: general
  // blocks and pages. A PART would be refused two checks later, so naming it
  // here sent the caller straight into the next refusal.
  const typed = [...known].map(([name, e]) => ({ name, kind: e.kind, nestedOnly: e.nestedOnly }));
  const general = new Set(generalBlockTypes(typed).map((t) => t.name));
  return {
    known,
    placeable: typed.filter((t) => t.kind === "page" || general.has(t.name)).map((t) => t.name),
    installed: rows.map((r) => r.name),
    blockTypes: (name) => known.get(name)?.def,
  };
}

/** The installed type by name, from the registry this write already loaded. */
export function requireType(reg: TypeRegistry, name: string): ContentTypeDef {
  const def = reg.known.get(name)?.def;
  if (!def) throw typeNotFound(name, reg.installed);
  return def;
}

/** What a write may point at: the content_item essentials of a referenced document. */
type TargetRow = { documentId: string; siteId: string; type: string; kind: string; deletedAt: Date | null };

/** Every documentId a document points at — reference fields and content-area
 *  `ref`s, through the same inline levels the placement guard walks. */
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

/**
 * The referenced document, or a self-teaching refusal when it cannot be pointed
 * at. Another site's document reads as unknown — deny-by-default, exactly as
 * every management read treats it — and that is what closes the cross-site
 * reference gap at write time.
 */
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
  // Enforced on the target's REAL type; the client's `type` is only a hint.
  const target = resolveTarget(scope.targets, scope.siteId, id, `${at}Field "${f.name}"`);
  if (f.allowedTypes.length && !f.allowedTypes.includes(target.type)) {
    throw Errors.validation(`${at}Field "${f.name}" does not allow references to "${target.type}"`);
  }
}

function assertBlockTypeAllowed(type: ContentTypeDef, f: FieldDef, bt: string, reg: TypeRegistry, at: string): ContentTypeDef {
  // An UNKNOWN blockType is rejected regardless of allowedBlocks. The default
  // `allowedBlocks: []` documents "any block", which used to mean "no check at
  // all": {blockType:"HerooBlock", inline:{titel:"Hi"}} saved 200, PUBLISHED
  // 200, and delivered `data:{}, fieldTypes:{}` — the inline payload silently
  // vanished. Three successes and a blank page is the retry loop rule #1 exists
  // to prevent, so the type must at least exist. Self-teaching (rule #2).
  const entry = reg.known.get(bt);
  if (!entry) {
    throw Errors.validation(
      `${at}Content area "${f.name}" got blockType "${bt}", which is not an installed content type — ` +
        `its inline data would be silently dropped at delivery. Available: ${reg.placeable.join(", ")}. ` +
        `(Create that block type first, or use one of these.)`,
    );
  }

  // `allowedBlocks` constrains BLOCK types only. A page dropped into a
  // content area is rendered as a teaser (Optimizely-style) and is always
  // placeable — its type name is never in allowedBlocks.
  if (f.allowedBlocks.length && !f.allowedBlocks.includes(bt) && entry.kind !== "page") {
    throw Errors.validation(`${at}Content area "${f.name}" does not allow block "${bt}"`);
  }

  // "Any block" means any GENERAL block. A nested-only type is a PART of
  // one specific parent (a Form's field blocks), so an area that never
  // named it has not opted in — and a part placed loose in a page body
  // delivers a block no frontend can render, the same success-then-blank
  // failure the unknown-blockType branch above exists to stop.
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
  // A shared reference must point at what it says it points at. Delivery
  // resolves the target's REAL type and drops anything it cannot see, so a
  // ref to a Form under blockType "HeroBlock", to a trashed block, or to
  // another site's document saved and published a block that rendered
  // nothing (rule #1). Pages stay placeable — they render as teasers.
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
  // Submissions are posted against a Form's documentId, and delivery
  // attaches `content.form` to an ITEM only — an inline Form has neither,
  // so it is authorable and dead at delivery.
  if (isFormType(bt)) {
    throw Errors.validation(
      `${subject} holds an INLINE Form. A Form must be placed as a SHARED block — ` +
        `submissions are posted against its documentId, which an inline block does not have. Create the Form under ` +
        `Blocks and reference it here: {"blockType":"Form","ref":"<the Form's documentId>","inline":null}.`,
    );
  }
  if (depth >= MAX_INLINE_DEPTH) {
    // REFUSED, not waved through. Coercion and schema validation walk
    // exactly MAX_INLINE_DEPTH inline levels, so anything below would reach
    // storage unchecked — and an unchecked level is precisely the hole this
    // guard closes, with nesting the cheapest way to reach it.
    throw Errors.validation(
      `Content areas nest at most ${MAX_INLINE_DEPTH} levels deep, and ${here} is level ${depth + 1}, so its ` +
        `payload cannot be checked. Flatten the structure — nothing renders content nested this far.`,
    );
  }
}

/**
 * Placement rules, applied at EVERY level of the document.
 *
 * This used to walk `type.fields` and stop there, while the schema layer in
 * packages/shared deliberately returned on an unknown block type because "the db
 * layer already refuses it". Both statements were true at the top level and
 * false below it — two guards each deferring to the other — so a mistyped type
 * nested inside another block (`FormTextFeild` among a Form's fields, a typo'd
 * accordion item) saved 200, PUBLISHED 200, and delivered
 * `{blockType:"FormTextFeild", data:{}, fieldTypes:{}}`. The question vanished
 * from the form and the caller collected two successes: the HerooBlock incident
 * one level deeper.
 *
 * `where` accumulates the path, because a refusal that cannot say WHERE turns a
 * one-step fix into a guess (rule #2).
 */
function assertPlacement(type: ContentTypeDef, data: Record<string, unknown>, scope: PlacementScope, where: string, depth: number): void {
  // Where this field sits. Empty at the top level, so the messages agents have
  // been reading since the HerooBlock fix stay byte-identical there.
  const at = depth === 0 ? "" : `In ${where}: `;
  for (const f of type.fields) {
    const v = data[f.name];
    if (v === null || v === undefined) continue;

    // Fields whose value names a content type (e.g. a ListPage's listedType) must
    // reference an INSTALLED type — never a hardcoded "fantasy" option. A list
    // page pointing at a non-existent type lists nothing and traps agents the
    // placement guard sends to create it (2026-06-07 incident).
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
  // Down into the block's own payload. A shared reference carries none.
  if (!b.inline) return;
  assertInlineAllowed(bt, depth, subject, here);
  assertPlacement(def, b.inline, scope, here, depth + 1);
}

/**
 * Enforce per-field placement rules ("allowed types"): a contentArea only accepts
 * blocks whose type is in `allowedBlocks`; a reference only accepts targets whose
 * type is in `allowedTypes`. Empty list = unrestricted. This makes the editor hint
 * a real, write-enforced invariant (an API client cannot bypass it), at every
 * level of the document. Every target is loaded ONCE and checked against what it
 * really is — existing, in `siteId` (the document's own site: shared blocks are
 * site-wide, so the section scope is the wrong partition), not trashed, and of
 * the type the write claims. Throws Errors.validation on the first violation.
 *
 * Called from `updateContent` and from `assertDraftPublishable`, so save and
 * publish are held to the same rules by construction.
 */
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

/**
 * An A/B experiment version (#125) is an alternative value for one content
 * area, so it gets exactly the verdict that area would: coercion, draft
 * validation with self-teaching errors, allowed blocks and reference targets.
 * Returns the coerced blocks.
 */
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

/**
 * The ONE path from a caller's raw field map to storable draft data: tolerant
 * coercion, relaxed (draft) validation with self-teaching errors, placement
 * rules, and the agent language guard. Shared by create and update so a value
 * gets exactly one verdict no matter which call carried it. Reads only — safe
 * to run before a transaction opens (its lookups must never borrow a second
 * pool connection from inside one).
 */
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
  // Tolerant coercion: fix the unambiguous field-shape mistakes agents make
  // (single block → array, doc → text, string → doc) before validating.
  const data = coerceData(type, raw, loc, reg.blockTypes, await localeCodes(db));

  // Draft save: relaxed validation (required fields not enforced). On failure
  // the message names each field's expected JSON shape (with an example), so an
  // agent can self-correct instead of guessing.
  // The resolver makes this validate INLINE block payloads too, not just the
  // document's own fields — a malformed block used to persist and fail only in
  // the visitor's browser (see contentAreaSchemaFor).
  const parsed = dataSchemaFor(type, false, reg.blockTypes).safeParse(data);
  if (!parsed.success) throw Errors.validation(formatDataValidation(parsed.error, type), failedFields(parsed.error));
  // Placement rules ARE enforced even on draft save (allowed blocks / ref types).
  await assertAllowedTypes(db, type, data, siteId, reg);

  // Agent write-time language guard: refuse strongly language-mismatched content
  // BEFORE it lands on the wrong locale branch. A draft is never re-checked
  // until publish, so without this an agent that forgets to switch locale leaves
  // (e.g.) a Norwegian page sitting silently on the 'en' branch (2026-06-08).
  // Agent provenance only — a human editor is never second-guessed; escape hatch
  // for deliberate cross-language writes. Mirrors the publish guard.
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

/**
 * The language of a draft's human-readable text vs the language its locale
 * branch expects — the shared core of the agent language/branch guards. Returns
 * the mismatch, or null when there's no strong signal (detectContentLanguage →
 * "unknown") or the branch is outside the detector's vocabulary.
 *
 * Includes `richtext` bodies (flattened to plain text): the bulk of a page's
 * language signal usually lives in the body, and omitting it (the original
 * publish guard did) let a Norwegian article whose only text-field is a short
 * title slip the check (2026-06-08).
 */
export function branchLanguageMismatch(
  type: ContentTypeDef,
  data: Record<string, unknown>,
  loc: string,
): { detected: "en" | "nb"; expected: "en" | "nb" } | null {
  const expected = expectedLanguageForLocale(loc);
  if (!expected) return null; // branch language outside the detector's vocabulary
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
