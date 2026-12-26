import { z } from "zod";
import safe from "safe-regex";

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

/**
 * Schemes a stored link may use. Same rule the richtext renderer already enforces
 * (`rtSafeHref` in packages/client) — but that guard is unreachable for a STRUCTURED
 * link field, whose `href` used to be accepted and delivered verbatim. So
 * `javascript:` / `data:` survived the write and reached every consumer; React
 * happens to neutralise `javascript:` hrefs, but @paperboycms/client is published for
 * arbitrary frontends (Astro `set:html`, Vue, vanilla) where it is live stored XSS on
 * the customer's public site. Rejected at the WRITE chokepoint, not patched at render.
 */
/**
 * Is this URL safe to store and deliver?
 *
 * The check is on the SCHEME, not a prefix allowlist. A schemeless value is a
 * relative URL ("about", "docs/x", "/path", "#anchor", "?q=1") and cannot execute
 * anything, so it is allowed — a prefix allowlist rejected plain relative links like
 * "x", which the richtext sanitizer's own fixture uses. Only an explicit
 * non-navigational scheme (javascript:, data:, vbscript:, file:, …) is dangerous.
 */
const SAFE_URL_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

/**
 * ASCII control characters (C0 + DEL). A URL containing one is never legitimate
 * authored content, and they defeat any scheme test because the HTML URL parser
 * normalises them AWAY before resolving:
 *
 *   - tab/LF/CR are stripped from ANYWHERE in a URL, so `java<TAB>script:` matches
 *     no scheme here (→ looks like a harmless relative URL) and then executes as
 *     `javascript:` in the browser.
 *   - leading C0 controls are also stripped, and JS `trim()` does not remove them,
 *     so `\x01javascript:` slipped past too.
 *
 * Rejecting the whole class beats enumerating the variants. Note SPACE is
 * deliberately NOT in here: the parser percent-encodes internal spaces rather
 * than removing them, so they cannot splice a scheme together, and real links
 * contain them.
 */
function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isSafeUrl(raw: string): boolean {
  if (hasControlChar(raw)) return false;
  const v = raw.trim();
  if (v === "") return true; // cleared input, not a link
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(v);
  if (!scheme) return true; // relative / anchor / query — no scheme to abuse
  return SAFE_URL_SCHEMES.has(scheme[1]!.toLowerCase());
}

/** ISO 8601: a date, optionally T time (seconds/ms/offset all optional) — covers
 *  a date input, a datetime-local input and a full-offset instant. */
export const ISO_8601 = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;

/** A structured link value. */
export const LinkValue = z.object({
  href: z
    .string()
    .max(2000)
    .refine((h) => isSafeUrl(h), {
      message:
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
      message: 'defaultValue is only supported on boolean fields, e.g. { "type": "boolean", "defaultValue": true }.',
      path: ["fields"],
    })
    // Field names must be unique within a type (else dataSchemaFor / delivery collide).
    .refine(
      (t) => new Set(t.fields.map((f) => f.name)).size === t.fields.length,
      { message: "Field names must be unique within a content type", path: ["fields"] },
    )
    // At most ONE field per seoRole — a second "title"/"description"/… is
    // ambiguous for the seo contract. Self-teaching message (agent-API rule 2).
    .refine(
      (t) => {
        const roles = t.fields.map((f) => f.seoRole).filter(Boolean) as string[];
        return new Set(roles).size === roles.length;
      },
      {
        message:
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
    message: "A block instance must be either inline or a shared reference, not both/neither.",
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
  .passthrough();
export type RichTextDoc = z.infer<typeof RichTextDoc>;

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
): z.ZodTypeAny {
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
): z.ZodTypeAny {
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
      const res = (inner as z.ZodObject<z.ZodRawShape>).strict().safeParse(b.inline);
      if (res.success) return;
      for (const issue of res.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, "inline", ...issue.path],
          message: `${def.name}.${issue.path.join(".") || "(block)"}: ${issue.message}`,
        });
      }
    });
  });
}

function dataSchemaAtDepth(
  type: ContentTypeDef,
  strict: boolean,
  blockTypes: BlockTypeResolver | undefined,
  depth: number,
): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of type.fields) {
    let s: z.ZodTypeAny;
    switch (f.type) {
      case "text":
        s = applyStringValidation(z.string(), f, strict);
        break;
      case "markdown":
        s = applyStringValidation(z.string(), f, strict);
        break;
      case "richtext":
        s = RichTextDoc; // a real TipTap doc, not just any object — see RichTextDoc
        break;
      case "boolean":
        s = z.boolean();
        break;
      case "number":
        s = applyNumberValidation(z.number(), f, strict);
        break;
      case "datetime": {
        // Empty is allowed (an unset field). "next tuesday" and other free text
        // are not: an invalid datetime silently poisons JSON-LD datePublished and
        // string sorting. Applies in draft AND publish — a datetime is never
        // validly half-written the way a required text field can be.
        s = z.string().refine((v) => v === "" || ISO_8601.test(v), {
          message: 'must be an ISO 8601 date/time (e.g. "2026-05-31T09:00" or "2026-05-31T09:00:00.000Z")',
        });
        break;
      }
      case "select": {
        const values = f.options.map((o) => o.value);
        // optionsFromContentTypes: the valid values are the INSTALLED content
        // types (validated in the db layer against reality), so don't pin to a
        // static option list here — a stale option must never gate.
        const one: z.ZodTypeAny =
          strict && values.length && !f.optionsFromContentTypes
            ? z.string().refine((v) => values.includes(v), "Invalid option")
            : z.string();
        s = f.multiple ? z.array(one) : one;
        break;
      }
      case "link":
        s = LinkValue;
        break;
      case "image":
      case "media":
        // An asset reference is a documentId into the media library — never a
        // URL or file path. A hotlinked URL used to persist with a success
        // response and deliver nothing (Harmonix 2026-06-12); reject it with
        // the fix spelled out instead (rules #1/#2). Applies in draft mode too:
        // the incident write was a draft save.
        s = z.string().regex(ASSET_DOCUMENT_ID, ASSET_DOCUMENT_ID_MESSAGE);
        break;
      case "reference":
        s = ReferenceValue;
        break;
      case "contentArea":
        s = blockTypes ? contentAreaSchemaFor(f, strict, blockTypes, depth) : ContentArea;
        break;
    }
    // Required only enforced in strict (publish) mode.
    shape[f.name] = strict && f.required ? s : s.optional().nullable();
  }
  return z.object(shape).passthrough();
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

/* --------------------- tolerant input coercion (agents) ------------------- */
// TipTap doc → Markdown / plain text. Agents reliably send rich docs for
// markdown/text fields; the conversion must PRESERVE STRUCTURE. (The previous
// flattener concatenated text nodes with no separators — "HeadingBody text…" —
// destroying the content while reporting success, which sent a real agent into
// a stuck retry loop.)
type TtNode = { type?: string; text?: string; content?: TtNode[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

/**
 * Stringify a scalar value (e.g. a TipTap attr, typed `unknown` but only ever a
 * scalar at runtime). Objects/arrays/null collapse to "" rather than the useless
 * "[object Object]" — and the explicit narrowing satisfies no-base-to-string.
 */
export function scalarToString(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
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

function ttInline(nodes: TtNode[] | undefined, md: boolean): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === "hardBreak") return md ? "  \n" : "\n";
      if (n.type === "image") return md ? `![${scalarToString(n.attrs?.alt)}](${scalarToString(n.attrs?.src)})` : scalarToString(n.attrs?.alt);
      let t = typeof n.text === "string" ? n.text : ttInline(n.content, md);
      if (md) {
        for (const m of n.marks ?? []) {
          if (m.type === "bold" || m.type === "strong") t = `**${t}**`;
          else if (m.type === "italic" || m.type === "em") t = `*${t}*`;
          else if (m.type === "code") t = `\`${t}\``;
          else if (m.type === "strike") t = `~~${t}~~`;
          else if (m.type === "link") t = `[${t}](${scalarToString(m.attrs?.href) || "#"})`;
        }
      }
      return t;
    })
    .join("");
}

function ttBlocks(nodes: TtNode[] | undefined, md: boolean): string[] {
  const out: string[] = [];
  for (const n of nodes ?? []) {
    switch (n.type) {
      case "heading": {
        const level = Number(n.attrs?.level);
        const lvl = Math.min(Math.max(Number.isFinite(level) ? level : 2, 1), 6);
        out.push(md ? `${"#".repeat(lvl)} ${ttInline(n.content, md)}` : ttInline(n.content, md));
        break;
      }
      case "paragraph":
        out.push(ttInline(n.content, md));
        break;
      case "bulletList":
      case "orderedList": {
        const lines = (n.content ?? []).map((li, i) => {
          const inner = ttBlocks(li.content, md).join(md ? "\n  " : "\n");
          return n.type === "orderedList" ? `${i + 1}. ${inner}` : md ? `- ${inner}` : `• ${inner}`;
        });
        out.push(lines.join("\n"));
        break;
      }
      case "blockquote":
        out.push(ttBlocks(n.content, md).join("\n\n").split("\n").map((l) => (md ? `> ${l}` : l)).join("\n"));
        break;
      case "codeBlock":
        out.push(md ? `\`\`\`\n${ttInline(n.content, false)}\n\`\`\`` : ttInline(n.content, false));
        break;
      case "horizontalRule":
        if (md) out.push("---");
        break;
      case "image":
        out.push(md ? `![${scalarToString(n.attrs?.alt)}](${scalarToString(n.attrs?.src)})` : scalarToString(n.attrs?.alt));
        break;
      default:
        // Unknown wrapper: descend; bare inline content becomes its own block.
        if (Array.isArray(n.content)) out.push(...ttBlocks(n.content, md));
        else if (typeof n.text === "string" && n.text) out.push(n.text);
    }
  }
  return out.filter((b) => b.trim() !== "");
}

/** TipTap doc → Markdown (structure preserved: headings, lists, marks, links). */
function tiptapToMarkdown(doc: unknown): string {
  const d = doc as TtNode;
  return ttBlocks(Array.isArray(d?.content) ? d.content : [d as TtNode], true).join("\n\n").trim();
}

/** TipTap doc → plain text, blocks separated (single-line `text` fields). */
export function tiptapToPlainText(doc: unknown): string {
  const d = doc as TtNode;
  return ttBlocks(Array.isArray(d?.content) ? d.content : [d as TtNode], false).join("\n").trim();
}
/**
 * Parse inline Markdown (code, links, bold, italic) into TipTap text nodes
 * with marks. Pragmatic, single-level: unmatched/over-nested markers fall
 * through as literal text. Precedence: code span → link → bold → italic.
 */
function mdInline(text: string): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  const pushText = (t: string, marks?: Array<Record<string, unknown>>) => {
    if (!t) return;
    nodes.push(marks && marks.length ? { type: "text", text: t, marks } : { type: "text", text: t });
  };
  const re = MD_PATTERNS.inline;
  let rest = text;
  while (rest.length) {
    const m = re.exec(rest);
    if (!m) {
      pushText(rest);
      break;
    }
    if (m.index > 0) pushText(rest.slice(0, m.index));
    const tok = m[0];
    if (m[1]) {
      pushText(tok.slice(1, -1), [{ type: "code" }]);
    } else if (m[2]) {
      const lm = MD_PATTERNS.link.exec(tok)!;
      pushText(lm[1]!, [{ type: "link", attrs: { href: lm[2] } }]);
    } else if (m[3]) {
      pushText(tok.replace(MD_PATTERNS.boldOpen, "").replace(MD_PATTERNS.boldClose, ""), [{ type: "bold" }]);
    } else if (m[4]) {
      pushText(tok.replace(MD_PATTERNS.italicOpen, "").replace(MD_PATTERNS.italicClose, ""), [{ type: "italic" }]);
    }
    rest = rest.slice(m.index + tok.length);
  }
  return nodes;
}

/**
 * Every regex the Markdown parser runs on agent-supplied text, in one place so a
 * test can hold each of them to safe-regex (no nested quantifiers). They run per
 * line on every Markdown string written to a richtext field, by any Author or
 * MCP token, so one backtracking pattern here is a one-request event-loop
 * freeze: `/^(\s*[-*_]\s*){3,}$/` doubled its runtime per "- " and took 1.3 s
 * at 27 markers.
 */
export const MD_PATTERNS = {
  newline: /\r\n?/g,
  blockStart: /^(#{1,6}\s|```|>\s?|\s*[-*+]\s+|\s*\d+\.\s+)/,
  whitespace: /\s+/g,
  /** Tested against the line with ALL whitespace removed: one marker kind, ≥3 of it (CommonMark). */
  thematicBreak: /^(?:-{3,}|\*{3,}|_{3,})$/,
  heading: /^(#{1,6})\s+(.*)$/,
  quote: /^>\s?/,
  bullet: /^\s*[-*+]\s+/,
  ordered: /^\s*\d+\.\s+/,
  // Inline precedence: code span → link → bold → italic. Underscore emphasis
  // needs a non-word boundary on both sides (CommonMark's intraword rule), or
  // `snake_case_name` is parsed as snake + *case* + name.
  inline: /(`[^`]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w))|(\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w))/,
  link: /\[([^\]]+)\]\(([^)\s]+)\)/,
  boldOpen: /^(\*\*|__)/,
  boldClose: /(\*\*|__)$/,
  italicOpen: /^[*_]/,
  italicClose: /[*_]$/,
} as const;

const isThematicBreak = (line: string): boolean => MD_PATTERNS.thematicBreak.test(line.replace(MD_PATTERNS.whitespace, ""));

/**
 * Markdown → TipTap doc, constrained to the richtext editor schema (StarterKit
 * heading 2/3 + lists/quote/code + Link). Agents send Markdown to richtext
 * fields (set_field is a plain string); wrapping it as literal plaintext
 * rendered "#", "**", "-" verbatim (2026-06-07). Pragmatic — common Markdown,
 * not full CommonMark — and the sanitizer normalises whatever this produces.
 */
function markdownToTiptapDoc(src: string): unknown {
  const lines = String(src).replace(MD_PATTERNS.newline, "\n").split("\n");
  const out: Array<Record<string, unknown>> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (line.trim().startsWith('```')) {
      i++;
      const buf: string[] = [];
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) buf.push(lines[i++]!);
      i++; // closing fence
      out.push({ type: "codeBlock", content: buf.length ? [{ type: "text", text: buf.join("\n") }] : [] });
      continue;
    }
    if (isThematicBreak(line)) {
      out.push({ type: "horizontalRule" });
      i++;
      continue;
    }
    const h = MD_PATTERNS.heading.exec(line);
    if (h) {
      out.push({ type: "heading", attrs: { level: clampHeadingLevel(h[1]!.length) }, content: mdInline(h[2]!.trim()) });
      i++;
      continue;
    }
    if (MD_PATTERNS.quote.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && MD_PATTERNS.quote.test(lines[i]!)) buf.push(lines[i++]!.replace(MD_PATTERNS.quote, ""));
      out.push({ type: "blockquote", content: [{ type: "paragraph", content: mdInline(buf.join("\n")) }] });
      continue;
    }
    if (MD_PATTERNS.bullet.test(line)) {
      const items: Array<Record<string, unknown>> = [];
      while (i < lines.length && MD_PATTERNS.bullet.test(lines[i]!)) {
        items.push({ type: "listItem", content: [{ type: "paragraph", content: mdInline(lines[i++]!.replace(MD_PATTERNS.bullet, "")) }] });
      }
      out.push({ type: "bulletList", content: items });
      continue;
    }
    if (MD_PATTERNS.ordered.test(line)) {
      const items: Array<Record<string, unknown>> = [];
      while (i < lines.length && MD_PATTERNS.ordered.test(lines[i]!)) {
        items.push({ type: "listItem", content: [{ type: "paragraph", content: mdInline(lines[i++]!.replace(MD_PATTERNS.ordered, "")) }] });
      }
      out.push({ type: "orderedList", content: items });
      continue;
    }
    // Paragraph: gather consecutive lines until a blank line or a block start.
    const buf = [line];
    i++;
    while (i < lines.length && lines[i]!.trim() !== "" && !MD_PATTERNS.blockStart.test(lines[i]!) && !isThematicBreak(lines[i]!)) {
      buf.push(lines[i++]!);
    }
    out.push({ type: "paragraph", content: mdInline(buf.join("\n")) });
  }
  return { type: "doc", content: out.length ? out : [{ type: "paragraph", content: [] }] };
}
function looksLikeTiptapDoc(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return o.type === "doc" || Array.isArray(o.content);
}
/* ---------------------- richtext (TipTap) sanitization -------------------- */
// The admin RichTextEditor is StarterKit (heading 2/3) + Link. ProseMirror
// hard-rejects ANY doc containing a node/mark type outside that schema, an
// empty text node, or content violating a node's content model — and TipTap
// then falls back to an EMPTY editor: one bad node blanks the whole document
// in the admin while delivery still renders it (and the next save from that
// editor would wipe the field). Agent-written docs reliably contain such nodes
// ({type:"separator"}, {text:""}, snake_case PM names), so every richtext
// write is normalized to the editor's schema here. Real incidents: an MCP
// write with `{"text":""}` and another with `{"type":"separator"}` each
// blanked the editor for the whole page.
const RICHTEXT_NODES = new Set([
  "doc", "paragraph", "text", "heading", "blockquote", "bulletList",
  "orderedList", "listItem", "codeBlock", "horizontalRule", "hardBreak",
  "image", // block-level <img> (drag a media asset into the editor)
]);
const RICHTEXT_MARKS = new Set(["bold", "italic", "strike", "code", "underline", "link"]);
// Unknown-but-unambiguous spellings agents produce → the canonical type.
const NODE_ALIASES: Record<string, string> = {
  separator: "horizontalRule", divider: "horizontalRule", hr: "horizontalRule",
  horizontal_rule: "horizontalRule", bullet_list: "bulletList", ordered_list: "orderedList",
  list_item: "listItem", code_block: "codeBlock", hard_break: "hardBreak", break: "hardBreak",
  img: "image", picture: "image",
};
const MARK_ALIASES: Record<string, string> = {
  strong: "bold", b: "bold", em: "italic", i: "italic",
  strikethrough: "strike", s: "strike", u: "underline", a: "link", hyperlink: "link",
};
/**
 * Attrs the admin editor itself emits, per node type (StarterKit heading 2/3,
 * codeBlock `language`, orderedList `start`/`type`; the AssetImage extension's
 * `width` + `data-document-id` on top of Image's own). Attrs are stored and
 * DELIVERED verbatim to every frontend, so anything outside this list — style,
 * class, event handlers, srcset — is dropped rather than passed through.
 */
const NODE_ATTRS: Record<string, ReadonlySet<string>> = {
  heading: new Set(["level"]),
  codeBlock: new Set(["language"]),
  orderedList: new Set(["start", "type"]),
  image: new Set(["src", "alt", "title", "width", "height", "data-document-id"]),
};
const LINK_ATTRS: ReadonlySet<string> = new Set(["href", "target", "rel", "title"]);
const LINK_TARGETS = new Set(["_blank", "_self"]);
/** The editor's configured heading levels (StarterKit `heading: { levels: [2, 3] }`). */
const HEADING_LEVEL = { min: 2, max: 3 };
const INLINE_NODES = new Set(["text", "hardBreak"]);
const VOID_NODES = new Set(["horizontalRule", "hardBreak", "image"]);
/** Parents whose content model is inline-only / block-only / listItem-only. */
const INLINE_PARENTS = new Set(["paragraph", "heading"]);
const BLOCK_PARENTS = new Set(["doc", "blockquote", "listItem"]);
const LIST_PARENTS = new Set(["bulletList", "orderedList"]);

type RtNode = Record<string, unknown>;

const clampHeadingLevel = (level: unknown): number =>
  typeof level === "number" && Number.isFinite(level) ? Math.min(Math.max(Math.round(level), HEADING_LEVEL.min), HEADING_LEVEL.max) : HEADING_LEVEL.min;

const isScalar = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v);

/** The allowlisted, scalar-valued subset of `attrs`; undefined when nothing survives. */
function keepAttrs(attrs: unknown, allowed: ReadonlySet<string> | undefined): RtNode | undefined {
  if (!allowed || !attrs || typeof attrs !== "object" || Array.isArray(attrs)) return undefined;
  const out: RtNode = {};
  for (const [k, v] of Object.entries(attrs as RtNode)) if (allowed.has(k) && isScalar(v)) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

/** Reduce a node's attrs to what the editor emits for its type (see NODE_ATTRS). */
function sanitizeAttrsInPlace(node: RtNode): void {
  const attrs = keepAttrs(node.attrs, NODE_ATTRS[node.type as string]);
  if (node.type === "heading") node.attrs = { ...attrs, level: clampHeadingLevel(attrs?.level) };
  else if (attrs) node.attrs = attrs;
  else delete node.attrs;
}

function linkAttrs(attrs: unknown): RtNode | undefined {
  const kept = keepAttrs(attrs, LINK_ATTRS);
  if (kept && "target" in kept && kept.target !== null && !LINK_TARGETS.has(kept.target as string)) delete kept.target;
  return kept;
}

/**
 * Sanitize a node's marks IN PLACE: drop non-objects, alias types, keep only allowed
 * mark types, drop a `link` whose href isn't safe, and keep only a link's own attrs.
 *
 * An empty result KEEPS the empty array — that is the pinned contract ("unknown marks
 * dropped, array kept"), and both call sites must agree on it or hoisting an image
 * breaks the sanitizer's fixpoint.
 *
 * There is exactly ONE of these on purpose. The per-node walk and the image-hoist path
 * each had their own copy, and when the href check was added to only one, an image
 * lifted out of an invalid container kept an unfiltered `javascript:` link mark — the
 * hole the check exists to close. The fixpoint property test (sanitize∘sanitize ===
 * sanitize) is what surfaced the divergence.
 */
function sanitizeMarksInPlace(node: RtNode): void {
  if (!Array.isArray(node.marks)) return;
  const marks = (node.marks as RtNode[])
    .filter((m) => m && typeof m === "object")
    .map((m) => ({ type: MARK_ALIASES[m.type as string] ?? m.type, attrs: m.attrs }))
    .filter((m) => RICHTEXT_MARKS.has(m.type as string))
    .flatMap((m): RtNode[] => {
      if (m.type !== "link") return [{ type: m.type }];
      const attrs = linkAttrs(m.attrs);
      const href = attrs?.href;
      return typeof href === "string" && isSafeUrl(href) ? [{ type: "link", attrs }] : [];
    });
  node.marks = marks;
}

/** Collect the inline (text/hardBreak) descendants of arbitrarily-nested nodes. */
function inlineDescendants(nodes: RtNode[]): RtNode[] {
  const out: RtNode[] = [];
  for (const n of nodes) {
    if (INLINE_NODES.has(n.type as string)) out.push(n);
    else if (Array.isArray(n.content)) out.push(...inlineDescendants(n.content as RtNode[]));
  }
  return out;
}

/** True when an image node carries a usable src (PM requires the attribute). */
function validImage(n: RtNode): boolean {
  const src = (n.attrs as RtNode | undefined)?.src;
  // Scheme-checked, not merely non-empty: an image node used to accept any string,
  // so `src: "javascript:…"` / `data:text/html;…` survived the write chokepoint and
  // was delivered verbatim by the PUBLIC Delivery API.
  return typeof src === "string" && src !== "" && isSafeUrl(src);
}

/** Collect valid image descendants of RAW (pre-sanitize) nodes, aliased. */
function collectImages(children: unknown): RtNode[] {
  if (!Array.isArray(children)) return [];
  const out: RtNode[] = [];
  for (const raw of children) {
    if (!raw || typeof raw !== "object") continue;
    const n = raw as RtNode;
    const t = NODE_ALIASES[(n.type as string) ?? ""] ?? n.type;
    if (t === "image") {
      if (validImage(n)) {
        const img: RtNode = { ...n, type: "image" };
        delete img.content;
        // Same helpers as the per-node pass — a hoisted image must be byte-identical
        // to what re-sanitizing would produce (fixpoint), marks and attrs included.
        sanitizeMarksInPlace(img);
        sanitizeAttrsInPlace(img);
        out.push(img);
      }
    } else {
      out.push(...collectImages(n.content));
    }
  }
  return out;
}

/** The keys a TipTap/ProseMirror node carries; everything else is dropped. */
const RT_NODE_KEYS = new Set(["type", "text", "attrs", "marks", "content"]);

/** Sanitize a node list against the parent's content model. Returns a clean list. */
function sanitizeRichTextNodes(children: unknown, parentType: string): RtNode[] {
  if (!Array.isArray(children)) return [];
  // Pass 1 — per node: alias types, drop unknown marks, strip empty text nodes,
  // recurse, and salvage the children of unknown node types (drop the husk;
  // ONE unknown husk would otherwise blank the entire document in the editor).
  const nodes: RtNode[] = [];
  for (const raw of children) {
    if (!raw || typeof raw !== "object") continue;
    // Rebuild from the TipTap node shape only: any other key (`html`, `onclick`,
    // `raw`…) would otherwise ride through to the public delivery output.
    // (Input key order is kept, as the old spread did, so sanitizing twice is
    // byte-identical.)
    const node: RtNode = {};
    for (const [key, value] of Object.entries(raw as RtNode)) {
      if (RT_NODE_KEYS.has(key)) node[key] = value;
    }
    const rawType = typeof node.type === "string" ? node.type : "";
    const type = NODE_ALIASES[rawType] ?? rawType;
    node.type = type;
    sanitizeMarksInPlace(node);
    sanitizeAttrsInPlace(node);
    if (type === "text") {
      // PM forbids empty text nodes; a text node never has content.
      if (typeof node.text !== "string" || node.text === "") continue;
      delete node.content;
      nodes.push(node);
      continue;
    }
    if (type === "image") {
      // PM requires the src attribute; a srcless image invalidates the doc.
      if (!validImage(node)) continue;
      delete node.content;
      nodes.push(node);
      continue;
    }
    if (VOID_NODES.has(type)) delete node.content;
    else node.content = sanitizeRichTextNodes(node.content, type);
    if (RICHTEXT_NODES.has(type)) {
      nodes.push(node);
      // Images can't live inside inline-only parents (paragraph/heading) and
      // would be silently dropped by the content-model pass — hoist them out
      // as block-level siblings instead.
      if (INLINE_PARENTS.has(type)) nodes.push(...collectImages((raw as RtNode).content));
    } else {
      // Unknown type: hoist its (already-sanitized) children into this position.
      const inner = (node.content as RtNode[] | undefined) ?? [];
      if (typeof node.text === "string" && node.text !== "") {
        nodes.push({ type: "text", text: node.text, ...(node.marks ? { marks: node.marks } : {}) });
      } else if (inner.length && inner.every((c) => INLINE_NODES.has(c.type as string))) {
        nodes.push({ type: "paragraph", content: inner });
      } else {
        nodes.push(...inner);
      }
    }
  }
  // Pass 2 — shape to the parent's content model (a structure violation also
  // makes PM reject the whole doc, e.g. a paragraph inside a paragraph).
  if (parentType === "codeBlock") {
    // code blocks allow text only, without marks
    return inlineDescendants(nodes)
      .filter((n) => n.type === "text")
      .map((n) => ({ type: "text", text: n.text }));
  }
  if (INLINE_PARENTS.has(parentType)) {
    // inline content only: flatten any block child to its inline descendants
    return nodes.flatMap((n) => (INLINE_NODES.has(n.type as string) ? [n] : inlineDescendants([n])));
  }
  if (LIST_PARENTS.has(parentType)) {
    // listItem children only: wrap loose blocks / inline runs. Empty containers
    // are dropped BEFORE wrapping (a listItem holding only an empty blockquote
    // is PM-invalid — found by the property suite's fixpoint check).
    const items: RtNode[] = [];
    for (const n of nodes) {
      if (isEmptyContainer(n)) continue;
      if (n.type === "listItem") items.push(n);
      else if (INLINE_NODES.has(n.type as string)) items.push({ type: "listItem", content: [{ type: "paragraph", content: [n] }] });
      else items.push({ type: "listItem", content: [n] });
    }
    return items.filter((i) => (i.content as RtNode[]).length > 0);
  }
  if (BLOCK_PARENTS.has(parentType)) {
    // block content only: group consecutive loose inline nodes into paragraphs,
    // drop block containers that ended up empty (PM requires block+), and wrap
    // loose listItems in a list (a bare listItem under doc/blockquote is
    // PM-invalid — found by the property suite's fixpoint check). Consecutive
    // loose items merge into one bulletList.
    const out: RtNode[] = [];
    let run: RtNode[] = [];
    const flush = () => {
      if (run.length) out.push({ type: "paragraph", content: run });
      run = [];
    };
    for (const n of nodes) {
      if (INLINE_NODES.has(n.type as string)) run.push(n);
      else {
        flush();
        if (isEmptyContainer(n)) continue;
        if (n.type === "listItem") {
          const prev = out[out.length - 1];
          if (prev && prev.type === "bulletList") (prev.content as RtNode[]).push(n);
          else out.push({ type: "bulletList", content: [n] });
        } else {
          out.push(n);
        }
      }
    }
    flush();
    return out;
  }
  return nodes;
}

/** A block container PM rejects when empty (block+ content model). */
function isEmptyContainer(n: RtNode): boolean {
  return (
    (n.type === "blockquote" || n.type === "listItem" || LIST_PARENTS.has(n.type as string)) &&
    !(n.content as RtNode[] | undefined)?.length
  );
}

/** Normalize a TipTap doc to the shape the admin editor can actually load. */
function sanitizeRichTextDoc(doc: unknown): unknown {
  const content = sanitizeRichTextNodes((doc as RtNode).content, "doc");
  // The fallback paragraph carries content: [] like every sanitized paragraph,
  // so sanitize(sanitize(x)) === sanitize(x) exactly (single-pass fixpoint).
  // Only type + content: any other doc-level key is dropped like a node's.
  return { type: "doc", content: content.length ? content : [{ type: "paragraph", content: [] }] };
}

/** Looks like a BCP-47-ish locale code ("en", "nb", "en-US", "nb-NO"). */
const LOCALE_KEY = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
/**
 * Short keys that MATCH the locale regex but are payload vocabulary, never
 * locales. Without this, {url: "/x.png"} on an image field was locale-unwrapped
 * into a bare string that persisted as a (bogus) documentId — found by the
 * property suite; real garbage-in-success-out.
 */
const NOT_LOCALE_KEYS = new Set(["url", "uri", "src", "alt", "ref", "rel", "img", "tag", "val", "raw"]);

/**
 * Single-key wrapper objects agents invent around a plain string. Observed
 * verbatim in a 2026-06-04 production run (three rejects in a row):
 * {type:'text', text:'X'} → {text:'X'} → {raw:'X'}. The inner string is
 * unambiguous — unwrap it. Only an optional `type` tag (string) may accompany
 * the single carrier key; anything else is NOT meaning-preserving and falls
 * through to the validation error.
 */
const TEXT_CARRIER_KEYS = new Set(["text", "value", "raw", "content", "markdown"]);
const LINK_KEYS = Object.keys(LinkValue.shape);
function hasLinkKey(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && LINK_KEYS.some((k) => k in value);
}
function unwrapTextCarrier(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const obj = value as Record<string, unknown>;
  if ("type" in obj && typeof obj.type !== "string") return value;
  const carriers = Object.keys(obj).filter((k) => k !== "type");
  if (carriers.length !== 1) return value;
  const k = carriers[0]!;
  return TEXT_CARRIER_KEYS.has(k) && typeof obj[k] === "string" ? obj[k] : value;
}

/**
 * Be liberal in what we accept (Postel's law) for the field-shape mistakes an
 * LLM agent reliably makes — coerced BEFORE validation. Conservative: only
 * unambiguous fixes; genuinely broken input still falls through to the helpful
 * validation error rather than being silently mangled.
 *  - any field wrapped as { <fieldName>: inner }  → inner  (self-keyed wrap)
 *  - any field wrapped as { <locale>: inner }     → inner  (locale-map wrap —
 *    the locale is selected by the request's locale param, never by the value;
 *    a real MCP agent burned 12 attempts on this one)
 *  - text/markdown/select/datetime/image given a single-key carrier → the
 *    inner string ({text}, {type:'text',text}, {value}, {type:'select',value},
 *    {raw}, {content}, {markdown})
 *  - text given a TipTap doc                      → plain text (blocks separated)
 *  - markdown given a TipTap doc                  → real Markdown (structure kept)
 *  - richtext given a plain string                → wrapped into a doc
 *  - richtext docs outside the editor schema      → normalized (see sanitizeRichTextDoc)
 *  - contentArea given a single block object      → wrapped in an array
 *  - image/media given a resolved asset object    → its documentId string
 */
export function coerceFieldValue(f: FieldDef, value: unknown, locale?: string, knownLocales?: readonly string[]): unknown {
  if (value == null) return value;
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1 && keys[0] === f.name) value = obj[f.name];
  }
  // Locale-map unwrap: {en: "..."} (agents copy the localized mental model into
  // the value). Unambiguous when every key IS one of the instance's locales; the
  // shape heuristic is only for callers with no locale list — it cannot tell
  // {id: "abc"} from {en: "abc"}, and `no` is a real locale, so no denylist can.
  const isLocaleKey = (k: string): boolean => (knownLocales ? knownLocales.includes(k) : LOCALE_KEY.test(k) && !NOT_LOCALE_KEYS.has(k));
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length > 0 && keys.every(isLocaleKey)) {
      const picked = locale && locale in obj ? obj[locale] : keys.length === 1 ? obj[keys[0]!] : undefined;
      if (picked !== undefined) value = picked;
    }
  }
  switch (f.type) {
    case "text": {
      const v = unwrapTextCarrier(value);
      return looksLikeTiptapDoc(v) ? tiptapToPlainText(v) : v;
    }
    case "markdown": {
      const v = unwrapTextCarrier(value);
      // Structure-preserving: headings/lists/marks become Markdown syntax.
      return looksLikeTiptapDoc(v) ? tiptapToMarkdown(v) : v;
    }
    case "richtext": {
      // A string is Markdown (agents send set_field strings) — parse its
      // structure into TipTap, don't wrap it as literal plaintext.
      const doc = typeof value === "string" ? markdownToTiptapDoc(value) : value;
      return looksLikeTiptapDoc(doc) ? sanitizeRichTextDoc(doc) : doc;
    }
    case "contentArea":
      return value && typeof value === "object" && !Array.isArray(value) && "blockType" in (value as object) ? [value] : value;
    case "select": {
      // Same carrier family on scalar fields — a real agent sent
      // {type:'select', value:'article'} / {type:'datetime', value:'…Z'} and
      // looped 8× on the reject (2026-06-07 13:0x run).
      let v = unwrapTextCarrier(value);
      if (!f.slugifyValues) return v;
      // Tag-style normalization (opt-in on the field): every surface writes the
      // same canonical slug, so "AI"/"ai"/"llama.cpp" can't fragment. A COMMA
      // string on a multiple field is the legacy/agent spelling of the array
      // ("ai, llama.cpp") — split it; slugs can never contain commas, so this
      // is unambiguous here (and only here: genuine option lists keep commas).
      if (f.multiple && typeof v === "string") v = v.split(",");
      if (Array.isArray(v)) {
        // A number is a tag too (2024 → "2024"). Anything else non-string stays
        // put for validation to reject — dropping it would be a silent data loss.
        const slugs = v
          .map((x) => (typeof x === "string" || typeof x === "number" ? slugifyValue(String(x)) : x))
          .filter((x) => x !== "");
        return [...new Set(slugs)];
      }
      return typeof v === "string" ? slugifyValue(v) : v;
    }
    case "datetime":
      return unwrapTextCarrier(value);
    case "image":
    case "media": {
      // {type:'image', value:'<assetId>'} — same run, same carrier family.
      const unwrapped = unwrapTextCarrier(value);
      // Agents also copy the RESOLVED read shape ({documentId, url, alt}) back
      // into a write — the write format is the asset documentId string.
      const id =
        unwrapped && typeof unwrapped === "object" ? (unwrapped as { documentId?: unknown }).documentId : undefined;
      const v = typeof id === "string" && id ? id : unwrapped;
      // "" is the cleared-input / failed-template artifact, never a reference —
      // normalize to null ("no image") instead of persisting an empty pseudo-id
      // with a success response (Harmonix 2026-06-12).
      return v === "" ? null : v;
    }
    case "link": {
      // A bare string is the destination. This is what makes retyping a
      // URL-shaped TEXT field to `link` safe: the stored strings coerce on the
      // next write instead of failing validation, and an agent that sends
      // "https://…" for a link field gets the obvious meaning rather than a
      // rejection. Meaning-preserving, so it belongs here (rule #3).
      //
      // An object that already carries a LinkValue key ({text:"Read more"}) IS a
      // partial link — `text` is its label, not a carrier for the destination.
      const unwrapped = hasLinkKey(value) ? value : unwrapTextCarrier(value);
      if (typeof unwrapped === "string") {
        const trimmed = unwrapped.trim();
        return trimmed === "" ? null : { href: trimmed };
      }
      if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
        const o = { ...(unwrapped as Record<string, unknown>) };
        // `url` is the name every other system uses for this key (and what
        // agents reach for); accept it rather than dropping the destination.
        if (typeof o.url === "string" && typeof o.href !== "string") {
          o.href = o.url;
          delete o.url;
        }
        // A resolved internal link read back into a write carries both; the
        // documentId is the authority, so don't let a stale href override it.
        if (typeof o.documentId === "string" && o.documentId) o.href = "";
        return o;
      }
      return unwrapped;
    }
    default:
      return value;
  }
}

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
 * Coerce one inline block's data with its OWN type definition. Only `inline` is
 * touched; the envelope (key/blockType/display/shared/ref) is structural and passes
 * through untouched. An unknown blockType is left alone rather than guessed at —
 * coercing against the wrong schema would be exactly the meaning-destroying
 * transform rule #1 forbids.
 */
interface CoerceScope {
  locale: string | undefined;
  blockTypes: BlockTypeResolver | undefined;
  /** The instance's locale codes; without them the locale-map unwrap falls back to a key-shape heuristic. */
  knownLocales: readonly string[] | undefined;
}

function coerceInlineBlock(value: unknown, scope: CoerceScope, depth: number): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const b = value as Record<string, unknown>;
  const inline = b.inline;
  if (!inline || typeof inline !== "object" || Array.isArray(inline)) return value;
  const def = typeof b.blockType === "string" ? scope.blockTypes?.(b.blockType) : undefined;
  if (!def) return value;
  return { ...b, inline: coerceDataAtDepth(def, inline as Record<string, unknown>, scope, depth) };
}

function coerceDataAtDepth(type: ContentTypeDef, data: Record<string, unknown>, scope: CoerceScope, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const f of type.fields) {
    if (!(f.name in out)) continue;
    out[f.name] = coerceFieldValue(f, out[f.name], scope.locale, scope.knownLocales);
    // Recurse into content areas so the chokepoint covers the WHOLE document, not
    // just its first level. Without this, a block's richtext field kept raw
    // Markdown (persisted, 200 OK, then rendered blank) while the identical
    // top-level field was correctly parsed — see shared-coerce-blocks.test.ts.
    if (f.type === "contentArea" && scope.blockTypes && depth < MAX_INLINE_DEPTH && Array.isArray(out[f.name])) {
      out[f.name] = (out[f.name] as unknown[]).map((b) => coerceInlineBlock(b, scope, depth + 1));
    }
  }
  return out;
}

/**
 * The tolerant-coercion chokepoint (agent-API rule #3): every write path funnels
 * through here so an agent mistake is absorbed in ONE place, or rejected.
 *
 * Pass `blockTypes` to also coerce content-area INLINE block data, and
 * `knownLocales` so only a REAL locale key is unwrapped. Both are optional only
 * so pure callers keep compiling; every real write path should supply both.
 */
export function coerceData(
  type: ContentTypeDef,
  data: Record<string, unknown>,
  locale?: string,
  blockTypes?: BlockTypeResolver,
  knownLocales?: readonly string[],
): Record<string, unknown> {
  return coerceDataAtDepth(type, data, { locale, blockTypes, knownLocales }, 0);
}

function applyStringValidation(base: z.ZodString, f: FieldDef, strict: boolean): z.ZodTypeAny {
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

function applyNumberValidation(base: z.ZodNumber, f: FieldDef, strict: boolean): z.ZodTypeAny {
  if (!strict || !f.validation) return base;
  let s = base;
  if (f.validation.min != null) s = s.min(f.validation.min);
  if (f.validation.max != null) s = s.max(f.validation.max);
  return s;
}
