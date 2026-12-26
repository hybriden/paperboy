import { z } from "zod";
import safe from "safe-regex";
import { isSafeUrl } from "./url.js";
import { scalarToString } from "./values.js";

/**
 * The content model is *data-driven*: content types are defined as data in a
 * registry (the `content_type` table), not hardcoded. These Zod schemas are the
 * single source of truth for what a content type / field / block instance looks
 * like, shared by the API (validation + OpenAPI), the admin (forms) and the
 * delivery layer (serialization / sanitization).
 */

/** A piece of content is one of three kinds. */
export const ContentKind = z.enum(["page", "block", "global"]);
export type ContentKind = z.infer<typeof ContentKind>;

/** Field primitive types supported by the MVP. */
export const FieldType = z.enum([
  "text", // short single-line string
  "markdown", // multi-line Markdown source (edited as a textarea; delivered as a string)
  "richtext", // TipTap JSON document
  "boolean",
  "number",
  "datetime", // ISO date/time string
  "select", // choice from a fixed option list (single or multiple)
  "link", // structured link {href, text?, target?, title?}
  "image", // reference to an image asset (documentId); resolved to {url,alt} in delivery
  "media", // legacy: raw asset documentId string
  "reference", // reference to another content item
  "contentArea", // ordered list of block instances (a "content area")
]);
export type FieldType = z.infer<typeof FieldType>;

/** A choice option for a `select` field. */
export const FieldOption = z.object({
  value: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
});
export type FieldOption = z.infer<typeof FieldOption>;

/** Per-field validation rules (per-field property validation). */
export const FieldValidation = z.object({
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().max(300).optional(), // regex source (anchored as given)
});
export type FieldValidation = z.infer<typeof FieldValidation>;

/** ISO 8601: a date, optionally T time (seconds/ms/offset all optional) — covers
 *  a date input, a datetime-local input and a full-offset instant. */
export const ISO_8601 = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;

/** A structured link value. */
export const LinkValue = z.object({
  href: z
    .string()
    .max(2000)
    .refine((h) => isSafeUrl(h), {
      error:
        'Link href must start with http://, https://, mailto:, tel:, "/" or "#" — other schemes (javascript:, data:) are rejected because they execute in the visitor\'s browser. Example: {"href":"https://example.com","text":"Example"}',
    })
    .default(""),
  /**
   * INTERNAL target: the documentId of a page in this site. Delivery resolves it
   * to that page's live urlPath at read time, so the link cannot rot — renaming
   * a slug or moving the page rewrites every link to it, and a link to a page
   * that is not published resolves to "" in the published perspective rather
   * than 404ing a visitor.
   *
   * A hand-typed path can do none of that: it is a string nobody can follow
   * backwards. Optimizely stores internal links as permanent GUID-based
   * references for the same reason, and explicitly does NOT support them on
   * plain string properties. The delivered shape keeps BOTH halves — the
   * identity and the resolved href — mirroring their headless
   * ContentReference {key, url}.
   */
  documentId: z.string().max(64).optional(),
  /** Fragment appended to the resolved path ("faq" → /about#faq). */
  anchor: z.string().max(120).optional(),
  text: z.string().max(300).optional(),
  target: z.enum(["_self", "_blank"]).optional(),
  title: z.string().max(300).optional(),
});
export type LinkValue = z.infer<typeof LinkValue>;

/** Definition of a single field on a content type (the lenient shape; see FieldDef). */
const FieldDefShape = z.object({
  name: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
    .max(60)
    // `data.toString` would read Object.prototype.toString wherever data[name] is checked for undefined.
    .refine((n) => !(n in Object.prototype), "Field name is a built-in object property (constructor, toString, …); choose another"),
  displayName: z.string().min(1).max(80),
  type: FieldType,
  /** Whether the field has an independent value per locale (document-level i18n). */
  localized: z.boolean().default(false),
  /** Required for *publish* (relaxed for drafts). */
  required: z.boolean().default(false),
  /**
   * Delivery exposure. SECURITY: default is "private" (fail-closed) — a field is
   * only returned by the public Delivery API when explicitly marked "public".
   */
  delivery: z.enum(["public", "private"]).default("private"),
  /** For contentArea: which block content-types may be placed here ([] = any non-nestedOnly block). Write-enforced (assertAllowedTypes); PAGES are always placeable as teasers. */
  allowedBlocks: z.array(z.string().max(60)).default([]),
  /** For reference: which content-types may be referenced ([] = any). Write-enforced. */
  allowedTypes: z.array(z.string().max(60)).default([]),
  /** For select: the choosable options. */
  options: z.array(FieldOption).default([]),
  /**
   * For select: the value names an INSTALLED content type (e.g. a ListPage's
   * listedType). The options reflect what content types actually exist — never
   * a hardcoded fantasy list — and the value is write-enforced against the
   * installed types in the db layer (a list page can't reference a type that
   * doesn't exist; 2026-06-07 incident).
   */
  optionsFromContentTypes: z.boolean().default(false),
  /** For select: allow choosing more than one option (value is then an array). */
  multiple: z.boolean().default(false),
  /**
   * For select: normalize every written value to a URL-safe slug (lowercase,
   * hyphens; æ/ø/å transliterated) and dedupe — for TAG-style free-form fields,
   * where "AI", "ai" and "llama.cpp" fragmenting into separate values breaks
   * tag pages and sitemaps downstream. Opt-in per field (a genuine option list
   * may be case-sensitive), enforced in the write chokepoint so every surface
   * (admin, REST, MCP) writes the same canonical form.
   */
  slugifyValues: z.boolean().default(false),
  /** Optional per-field validation rules (text length, number range, regex). */
  validation: FieldValidation.optional(),
  /** Tab/group in the All-Properties editor. */
  group: z.string().min(1).max(60).default("Content"),
  helpText: z.string().max(300).optional(),
  /**
   * For boolean: the value a NEW item starts with. Applied once, when the item
   * is created (createContent), never to existing content — so adding a field
   * with a default to a type in use changes nothing already written.
   */
  defaultValue: z.boolean().optional(),
  /**
   * SEO meaning of this field, for the delivered `seo`/`jsonLd` contract. Lets
   * ANY field declare its role (decoupled from field names) — delivery reads
   * the value of the field tagged "title"/"description"/"image"/etc. Explicit
   * metaTitle/metaDescription/ogImage still override the role-derived value.
   */
  seoRole: z
    .enum(["title", "description", "image", "datePublished", "dateModified", "author", "keywords"])
    .optional(),
  /**
   * schema.org property this field's value feeds in the delivered JSON-LD
   * (e.g. "startDate", "sku", "offers.price" — one dot level builds a nested
   * object, with a known wrapper @type injected). Complements seoRole: the
   * roles cover the universal CreativeWork meta; schemaProp carries the
   * @type-specific properties (Event dates, Product offers). Private fields
   * never reach the jsonLd regardless of this tag.
   */
  schemaProp: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)?$/)
    .max(80)
    .optional(),
});
/**
 * Strict on WRITE: an unknown key is refused, never stripped. A stripped
 * `deliver: "public"` or `localised: true` used to create the field private /
 * non-localized with a 200 — the caller learned only when delivery omitted it
 * (agent-API rule #2). Stored rows are read through the lenient shape instead
 * (parseStoredContentTypeDef), so a key an older schema wrote can't 500 a listing.
 */
export const FieldDef = FieldDefShape.strict();
export type FieldDef = z.infer<typeof FieldDef>;

/** A content type (e.g. "StandardPage", "HeroBlock"). */
const ContentTypeDefShape = z
  .object({
    name: z.string().regex(/^[A-Z][a-zA-Z0-9]*$/).max(60),
    displayName: z.string().min(1).max(80),
    kind: ContentKind,
    description: z.string().max(300).default(""),
    icon: z.string().max(40).default("file"),
    fields: z.array(FieldDef).max(60),
    /**
     * schema.org @type for the delivered JSON-LD (e.g. "Article", "BlogPosting",
     * "CollectionPage", "WebPage"). Omitted → delivery derives a sensible default
     * from the type's roles/fields (dated → Article/BlogPosting; has listedType →
     * CollectionPage; else WebPage).
     */
    schemaType: z.string().max(60).optional(),
    /**
     * AVAILABILITY: this type is only ever a PART of something else, so it is
     * never offered where "any block" goes.
     *
     * `allowedBlocks` states the rule from the container's side and defaults to
     * "any block", which left no way to say the opposite — that a type has no
     * standalone meaning. The ten form field blocks are the case in point: a
     * "Date field" is only interpretable by the Form that compiles it into a
     * spec, yet every content area with no allow-list offered all ten of them
     * alongside real page blocks.
     *
     * A nested-only type is excluded from the unconstrained block palette and
     * picker, grouped apart in the content-type list, and ignored by the
     * unused-blocks housekeeping count. It stays fully listed in a content
     * area's `allowedBlocks` picker — that is how a container opts in — and it
     * stays a normal block otherwise: shareable (one Consent checkbox reused
     * across forms), versioned, localized, RBAC'd, editable over MCP.
     *
     * This is availability metadata, deliberately NOT a fourth `kind`: kind
     * carries storage semantics (page → slug/tree, block → inline/shareable,
     * global → singleton) that a part does not change. Storyblok's
     * nestable-vs-content-type setting and Optimizely's AvailableContentTypes
     * are the same idea; Umbraco Forms instead makes fields a separate
     * subsystem and re-implements versioning and permissions around them.
     */
    nestedOnly: z.boolean().default(false),
    /**
     * SCOPE: the site this type belongs to, or null = shared by every site.
     * A site sees the shared types plus its own; a type bound to another site
     * is not offered, listed or writable there. Kept in its own column, never
     * in the stored definition. On update, omitted = unchanged.
     */
    siteId: z.string().max(80).nullable().optional(),
  });

/** The cross-field rules every definition must satisfy, strict or stored. */
const withTypeRules = <T extends z.ZodType<{ fields: Array<{ name: string; type: string; seoRole?: string; defaultValue?: boolean }> }>>(schema: T): T =>
  schema
    .refine((t) => t.fields.every((f) => f.defaultValue === undefined || f.type === "boolean"), {
      error: 'defaultValue is only supported on boolean fields, e.g. { "type": "boolean", "defaultValue": true }.',
      path: ["fields"],
    })
    // Field names must be unique within a type (else dataSchemaFor / delivery collide).
    .refine(
      (t) => new Set(t.fields.map((f) => f.name)).size === t.fields.length,
      { error: "Field names must be unique within a content type", path: ["fields"] },
    )
    // At most ONE field per seoRole — a second "title"/"description"/… is
    // ambiguous for the seo contract. Self-teaching message (agent-API rule 2).
    .refine(
      (t) => {
        const roles = t.fields.map((f) => f.seoRole).filter(Boolean);
        return new Set(roles).size === roles.length;
      },
      {
        error:
          "Each seoRole (title/description/image/datePublished/dateModified/author/keywords) may be used by at most one field — two fields claim the same role.",
        path: ["fields"],
      },
    );

/** Strict at every level — see FieldDef for why a typo'd key must be refused. */
export const ContentTypeDef = withTypeRules(ContentTypeDefShape.strict());
export type ContentTypeDef = z.infer<typeof ContentTypeDef>;
/** Lenient twin for rows already in the database (unknown keys stripped on READ). */
const ContentTypeDefStored = withTypeRules(ContentTypeDefShape.extend({ fields: z.array(FieldDefShape) }));

/**
 * The reserved SEO field group — INTRINSIC to every page. Defined ONCE here,
 * never stored in a type's definition: injected at read time (withSeoGroup) and
 * stripped at write time (toStoredDefinition). So every page kind has it
 * automatically (incl. custom types), it can't be removed, and it can't drift.
 * These are the OUTPUT-control fields (meta/og/twitter/canonical/noindex); the
 * CONTENT fields a type author defines (heading/title/…) carry the seoRoles.
 */
export const SEO_GROUP: FieldDef[] = (
  [
    { name: "metaTitle", displayName: "Meta title", type: "text", localized: true, delivery: "public", group: "SEO", validation: { maxLength: 70 }, helpText: "The <title> tag. Aim for ≤ 60 characters." },
    { name: "metaDescription", displayName: "Meta description", type: "text", localized: true, delivery: "public", group: "SEO", validation: { maxLength: 200 }, helpText: "Search-result snippet. Aim for ≤ 160 characters." },
    { name: "canonicalUrl", displayName: "Canonical URL", type: "text", localized: false, delivery: "public", group: "SEO", helpText: "Absolute URL of the canonical version (optional)." },
    { name: "noIndex", displayName: "Hide from search engines (noindex)", type: "boolean", localized: false, delivery: "public", group: "SEO" },
    { name: "ogTitle", displayName: "Social title (Open Graph)", type: "text", localized: true, delivery: "public", group: "SEO", helpText: "Falls back to the meta title." },
    { name: "ogDescription", displayName: "Social description (Open Graph)", type: "text", localized: true, delivery: "public", group: "SEO", helpText: "Falls back to the meta description." },
    { name: "ogImage", displayName: "Social share image", type: "image", localized: false, delivery: "public", group: "SEO", helpText: "Shown when shared. 1200×630 recommended." },
    { name: "ogType", displayName: "Open Graph type", type: "select", localized: false, delivery: "public", group: "SEO", options: [{ value: "website", label: "Website" }, { value: "article", label: "Article" }] },
    { name: "twitterCard", displayName: "Twitter card", type: "select", localized: false, delivery: "public", group: "SEO", options: [{ value: "summary", label: "Summary" }, { value: "summary_large_image", label: "Summary, large image" }] },
  ] as const
).map((f) => FieldDef.parse(f));

/** The reserved SEO field names (system-managed; never stored per type). */
export const SEO_FIELD_NAMES: ReadonlySet<string> = new Set(SEO_GROUP.map((f) => f.name));

/**
 * Read-time augmentation: every PAGE kind gets the reserved SEO group. Strips
 * any stored field that collides with a reserved name first (canonical wins,
 * can't drift), then appends the group — so this is idempotent and a stale
 * stored SEO field can never shadow the canonical one.
 */
export function withSeoGroup(def: ContentTypeDef): ContentTypeDef {
  if (def.kind !== "page") return def;
  const fields = def.fields.filter((f) => !SEO_FIELD_NAMES.has(f.name)).concat(SEO_GROUP);
  return { ...def, fields };
}

/** Write-time: what a definition stores. The reserved SEO fields are injected
 *  on read and the scope (`siteId`) lives in its own column, so neither is persisted. */
export function toStoredDefinition(def: ContentTypeDef): ContentTypeDef {
  const { siteId: _scope, ...rest } = def;
  return { ...rest, fields: def.fields.filter((f) => !SEO_FIELD_NAMES.has(f.name)) };
}

/**
 * Read-time normalization for STORED definitions — the only way a stored row
 * may be turned back into a ContentTypeDef. A row written before a FieldDef
 * key existed simply lacks that key; parsing through the current schema fills
 * every .default(), so consumers — and response serialization, which since
 * Zod 4 / fastify-type-provider-zod v7 validates the response AS-IS instead of
 * backfilling defaults — always see a current-shape definition. (Skipping this
 * turned every pre-`optionsFromContentTypes` row into an opaque 500 on
 * GET /manage/content-types, found live 2026-08-13.) Also appends the reserved
 * SEO group for page kinds.
 */
export function parseStoredContentTypeDef(raw: unknown): ContentTypeDef {
  return withSeoGroup(ContentTypeDefStored.parse(raw));
}

/** Display option for a block placed in a content area. */
export const BlockDisplayOption = z.enum(["automatic", "full", "wide", "narrow"]);
export type BlockDisplayOption = z.infer<typeof BlockDisplayOption>;

/**
 * A block instance inside a content area. It is either:
 *  - inline: page-local block data embedded directly, or
 *  - shared: a reference to a standalone block content item (documentId).
 */
export const BlockInstance = z
  .object({
    /** Stable key for React reconciliation / drag-drop. */
    key: z.string(),
    blockType: z.string(),
    display: BlockDisplayOption.default("automatic"),
    /** Inline block payload (page-local). Mutually exclusive with `ref`. */
    inline: z.record(z.string(), z.unknown()).nullable().default(null),
    /** Shared block reference (documentId). Mutually exclusive with `inline`. */
    ref: z.string().nullable().default(null),
  })
  .refine((b) => (b.inline === null) !== (b.ref === null), {
    error: "A block instance must be either inline or a shared reference, not both/neither.",
  });
export type BlockInstance = z.infer<typeof BlockInstance>;

/** A content area value is an ordered list of block instances. */
export const ContentArea = z.array(BlockInstance);
export type ContentArea = z.infer<typeof ContentArea>;

/** A reference field value. `type` is a denormalised hint — delivery resolves
 *  the real type at read time, so it's optional on write. */
export const ReferenceValue = z.object({
  documentId: z.string(),
  type: z.string().optional(),
});
export type ReferenceValue = z.infer<typeof ReferenceValue>;

/**
 * A TipTap richtext document. The coercion chokepoint guarantees this exact
 * top-level shape for EVERY richtext write — a plain string is parsed into a doc
 * (markdownToTiptapDoc) and any doc-ish value is normalized to the editor schema
 * (sanitizeRichTextDoc), both of which return `{type:"doc", content:[…]}`. So a
 * value that arrives here NOT shaped like a doc never went through that path: it
 * is a foreign richtext dialect (Editor.js/Slate/ProseMirror-state) or scalar
 * garbage that the TipTap editor renders BLANK. Validating it as `z.record`
 * (any object) is what let the 2026-06-08 "malformed body" class persist
 * silently; require the real doc shape so it is REJECTED with the format hint
 * instead. Node-level validity is the sanitizer's job (and is test-pinned); this
 * only fences the top-level contract. */
export const RichTextDoc = z
  .object({ type: z.literal("doc"), content: z.array(z.record(z.string(), z.unknown())) })
  .loose();
export type RichTextDoc = z.infer<typeof RichTextDoc>;

/**
 * Resolve a BLOCK content type by name, so a content area's inline data can be
 * coerced with the block's own field definitions.
 */
export type BlockTypeResolver = (name: string) => ContentTypeDef | undefined;

/** How deep a content area may nest inline blocks. Coercion, schema validation
 *  and the db layer's placement guard all read THIS constant, so the three
 *  cannot disagree about what a legal document looks like. */
export const MAX_INLINE_DEPTH = 10;

/**
 * What an image/media field VALUE must look like: a nanoid-style asset
 * documentId (letters/digits/_/- only). Anything with a '/', ':' or '.' —
 * URLs, file paths, data URIs — is an address, not an asset reference, and
 * delivery would resolve it to nothing.
 */
const ASSET_DOCUMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ASSET_DOCUMENT_ID_MESSAGE =
  "must reference the media library by asset documentId, not a URL or file path. " +
  "Get one first: upload the file, or import a stock photo (MCP: upload_asset {url}, or search_stock_images → upload_asset {stockImageId}; " +
  "admin: the image field's Choose button), then send the documentId it returns";

/**
 * Build a Zod object schema for a content type's `data` payload from its field
 * defs. `strict` = enforce required fields (used at publish time); when false,
 * required fields may be missing (draft save).
 */
export function dataSchemaFor(
  type: ContentTypeDef,
  strict: boolean,
  blockTypes?: BlockTypeResolver,
): z.ZodType {
  return dataSchemaAtDepth(type, strict, blockTypes, 0);
}

/**
 * Validate the INLINE payload of every block in a content area against that
 * block type's OWN schema, and reject an unknown `blockType`.
 *
 * Without this, `inline` was `Record<string, unknown>`: a malformed block —
 * missing the fields its type declares, or carrying keys the type has never
 * heard of — persisted with a 200 and only failed at render time, in the
 * visitor's browser. That is rule #1 (never garbage-in-success-out) with the
 * failure moved one system away from the person who caused it. It matters most
 * for FORM field blocks, where a bad definition reaches a public form, but the
 * gap was general so the fix is general.
 *
 * Inline objects are STRICT (unknown keys rejected, unlike the passthrough at
 * document level): a key the block type doesn't declare is never delivered, so
 * accepting it only stores a lie. Verified against production data before
 * enabling — no existing block carried an undeclared key.
 */
function contentAreaSchemaFor(
  field: FieldDef,
  strict: boolean,
  blockTypes: BlockTypeResolver,
  depth: number,
): z.ZodType {
  return ContentArea.superRefine((blocks, ctx) => {
    if (depth >= MAX_INLINE_DEPTH) return;
    blocks.forEach((b, i) => {
      if (b.inline === null) return; // a shared reference carries no payload
      const def = blockTypes(b.blockType);
      // An UNKNOWN block type is not this check's business: `assertAllowedTypes`
      // in the db layer already refuses it, with the canonical "not an installed
      // content type" message that names the installed alternatives. Reporting
      // it here too would shadow that better error with a worse one.
      if (!def) return;
      const inner = dataSchemaAtDepth(def, strict, blockTypes, depth + 1);
      const res = inner.strict().safeParse(b.inline);
      if (res.success) return;
      for (const issue of res.error.issues) {
        ctx.addIssue({
          code: "custom",
          path: [i, "inline", ...issue.path],
          message: `${def.name}.${issue.path.join(".") || "(block)"}: ${issue.message}`,
        });
      }
    });
  });
}

function fieldSchema(f: FieldDef, strict: boolean, blockTypes: BlockTypeResolver | undefined, depth: number): z.ZodType {
  switch (f.type) {
    case "text":
      return applyStringValidation(z.string(), f, strict);
    case "markdown":
      return applyStringValidation(z.string(), f, strict);
    case "richtext":
      return RichTextDoc; // a real TipTap doc, not just any object — see RichTextDoc
    case "boolean":
      return z.boolean();
    case "number":
      return applyNumberValidation(z.number(), f, strict);
    case "datetime": {
      // Empty is allowed (an unset field). "next tuesday" and other free text
      // are not: an invalid datetime silently poisons JSON-LD datePublished and
      // string sorting. Applies in draft AND publish — a datetime is never
      // validly half-written the way a required text field can be.
      return z.string().refine((v) => v === "" || ISO_8601.test(v), {
        error: 'must be an ISO 8601 date/time (e.g. "2026-05-31T09:00" or "2026-05-31T09:00:00.000Z")',
      });
    }
    case "select": {
      const values = f.options.map((o) => o.value);
      // optionsFromContentTypes: the valid values are the INSTALLED content
      // types (validated in the db layer against reality), so don't pin to a
      // static option list here — a stale option must never gate.
      const one: z.ZodType =
        strict && values.length && !f.optionsFromContentTypes
          ? z.string().refine((v) => values.includes(v), "Invalid option")
          : z.string();
      return f.multiple ? z.array(one) : one;
    }
    case "link":
      return LinkValue;
    case "image":
    case "media":
      // An asset reference is a documentId into the media library — never a
      // URL or file path. A hotlinked URL used to persist with a success
      // response and deliver nothing (Harmonix 2026-06-12); reject it with
      // the fix spelled out instead (rules #1/#2). Applies in draft mode too:
      // the incident write was a draft save.
      return z.string().regex(ASSET_DOCUMENT_ID, ASSET_DOCUMENT_ID_MESSAGE);
    case "reference":
      return ReferenceValue;
    case "contentArea":
      return blockTypes ? contentAreaSchemaFor(f, strict, blockTypes, depth) : ContentArea;
  }
}

function dataSchemaAtDepth(type: ContentTypeDef, strict: boolean, blockTypes: BlockTypeResolver | undefined, depth: number) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of type.fields) {
    const s = fieldSchema(f, strict, blockTypes, depth);
    // Required only enforced in strict (publish) mode.
    shape[f.name] = strict && f.required ? s : s.optional().nullable();
  }
  return z.object(shape).loose();
}

/**
 * Human/agent-readable description of the JSON shape a field's value must take —
 * the inverse documentation of `dataSchemaFor`. Surfaced in the MCP content-type
 * output and in validation error messages so an agent (or a person) knows
 * exactly what to send for each field type, with a copyable example.
 */
export function fieldFormatHint(f: FieldDef): { format: string; example: unknown } {
  switch (f.type) {
    case "text":
      return { format: "a plain string", example: "Some text" };
    case "markdown":
      return { format: "a plain string containing Markdown", example: "## Heading\n\nA paragraph with **bold** text." };
    case "richtext":
      return {
        format: "a TipTap document (JSON object, not a string)",
        example: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] },
      };
    case "boolean":
      return { format: "a boolean", example: true };
    case "number":
      return { format: "a number", example: 3 };
    case "datetime":
      return { format: "an ISO-8601 datetime string", example: "2026-01-15T09:00:00.000Z" };
    case "select": {
      const slug = f.slugifyValues ? " (values are normalized to URL-safe slugs: lowercase, hyphens — e.g. 'Llama.CPP' → 'llama-cpp')" : "";
      return f.multiple
        ? { format: `an array of option-value strings${slug}`, example: f.options.slice(0, 1).map((o) => o.value) }
        : { format: `one option-value string${slug}`, example: f.options[0]?.value ?? "option-value" };
    }
    case "link":
      return { format: "an object { href, text?, target? }", example: { href: "https://example.com", text: "Example" } };
    case "image":
    case "media":
      return { format: "an asset documentId string", example: "asset_documentId" };
    case "reference":
      return { format: "an object { documentId, type? }", example: { documentId: "page_documentId", type: "ArticlePage" } };
    case "contentArea":
      return {
        format: "an ARRAY of block instances",
        example: [{ key: "b1", blockType: "HeroBlock", display: "full", ref: null, inline: { title: "…" } }],
      };
  }
}

/**
 * The block types offerable where a content area allows ANY block.
 *
 * ONE authority for "any block", because five surfaces asked the question
 * separately (the palette's no-allow-list fallback, the reuse picker, the
 * content-type list's counts, the unused-blocks housekeeping) and each would
 * otherwise have to remember the `nestedOnly` half of it.
 */
export function generalBlockTypes<T extends { kind: string; nestedOnly?: boolean }>(types: T[]): T[] {
  return types.filter((t) => t.kind === "block" && !t.nestedOnly);
}

/** The other half of the PARTS rule: names of the types only ever nested inside another. */
export function partTypeNames(types: Array<{ name: string; nestedOnly?: boolean }>): Set<string> {
  return new Set(types.filter((t) => t.nestedOnly).map((t) => t.name));
}

/**
 * Canonical URL-safe slug for a tag-style select value. Deterministic and
 * shared by every write path (and mirrorable by frontends for tag URLs):
 * lowercase, Norwegian letters transliterated, diacritics stripped, every
 * non-alphanumeric run collapsed to one hyphen.
 * "Llama.CPP" → "llama-cpp", "RTX Spark" → "rtx-spark", "Blåbær" → "blabaer".
 */
export function slugifyValue(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/å/g, "a")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, ""); // [^a-z0-9]+ already collapsed every run to one "-"
}

/** Locale-aware, case-insensitive, digit-numeric string ordering. Raw `<`/`>`
 *  compared by UTF-16 code point — "Banana" before "apple", æøå after z — on a
 *  project that handles æøå deliberately elsewhere. One collator, reused. */
const KEY_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Order two field values: numbers numerically, everything else as collated
 *  strings; missing (null/undefined) values sort last. */
export function compareKeys(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // missing values sort last
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return KEY_COLLATOR.compare(scalarToString(a), scalarToString(b));
}

/**
 * Sort items per an "[-]key" rule with compareKeys semantics: missing values
 * stay last regardless of direction; equal keys keep the incoming order (stable).
 * The ONE home for list-rule ordering — delivery lists and the rule-sorted
 * content tree both use it, so admin and readers can never disagree on order.
 */
export function sortByRule<T>(items: T[], rule: string, keyOf: (item: T, field: string) => unknown): T[] {
  const descending = rule.startsWith("-");
  const field = descending ? rule.slice(1) : rule;
  return [...items].sort((a, b) => {
    const ka = keyOf(a, field);
    const kb = keyOf(b, field);
    const cmp = compareKeys(ka, kb);
    if (cmp === 0 || ka == null || kb == null) return cmp;
    return descending ? -cmp : cmp;
  });
}

function applyStringValidation(base: z.ZodString, f: FieldDef, strict: boolean): z.ZodType {
  if (!strict || !f.validation) return base;
  let s = base;
  if (f.validation.minLength != null) s = s.min(f.validation.minLength);
  if (f.validation.maxLength != null) s = s.max(f.validation.maxLength);
  // Only a ReDoS-safe pattern is compiled — a catastrophic one would block the
  // event loop when validated against input (same class as the form-field
  // pattern). Unsafe or invalid → not enforced, never crashes validation.
  if (f.validation.pattern && safe(f.validation.pattern)) {
    try {
      s = s.regex(new RegExp(f.validation.pattern));
    } catch {
      /* an invalid stored pattern must not crash validation */
    }
  }
  return s;
}

function applyNumberValidation(base: z.ZodNumber, f: FieldDef, strict: boolean): z.ZodType {
  if (!strict || !f.validation) return base;
  let s = base;
  if (f.validation.min != null) s = s.min(f.validation.min);
  if (f.validation.max != null) s = s.max(f.validation.max);
  return s;
}
