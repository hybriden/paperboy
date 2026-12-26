import { z } from "zod";
import safe from "safe-regex";
import { isSafeUrl } from "./url.js";
import { scalarToString } from "./values.js";

export const ContentKind = z.enum(["page", "block", "global"]);
export type ContentKind = z.infer<typeof ContentKind>;

export const FieldType = z.enum([
  "text",
  "markdown",
  "richtext",
  "boolean",
  "number",
  "datetime",
  "select",
  "link",
  "image",
  "media",
  "reference",
  "contentArea",
]);
export type FieldType = z.infer<typeof FieldType>;

export const FieldOption = z.object({
  value: z.string().min(1).max(120),
  label: z.string().min(1).max(120),
});
export type FieldOption = z.infer<typeof FieldOption>;

export const FieldValidation = z.object({
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().positive().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().max(300).optional(),
});
export type FieldValidation = z.infer<typeof FieldValidation>;

export const ISO_8601 = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;

export const LinkValue = z.object({
  href: z
    .string()
    .max(2000)
    .refine((h) => isSafeUrl(h), {
      error:
        'Link href must start with http://, https://, mailto:, tel:, "/" or "#" — other schemes (javascript:, data:) are rejected because they execute in the visitor\'s browser. Example: {"href":"https://example.com","text":"Example"}',
    })
    .default(""),
  documentId: z.string().max(64).optional(),
  anchor: z.string().max(120).optional(),
  text: z.string().max(300).optional(),
  target: z.enum(["_self", "_blank"]).optional(),
  title: z.string().max(300).optional(),
});
export type LinkValue = z.infer<typeof LinkValue>;

const FieldDefShape = z.object({
  name: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
    .max(60)
    // Why: Reading data.toString would find the built-in method wherever a field is checked for undefined.
    .refine((n) => !(n in Object.prototype), "Field name is a built-in object property (constructor, toString, …); choose another"),
  displayName: z.string().min(1).max(80),
  type: FieldType,
  localized: z.boolean().default(false),
  required: z.boolean().default(false),
  // Why: The default must stay private, so a field only reaches the public API when someone chose that.
  delivery: z.enum(["public", "private"]).default("private"),
  allowedBlocks: z.array(z.string().max(60)).default([]),
  allowedTypes: z.array(z.string().max(60)).default([]),
  options: z.array(FieldOption).default([]),
  optionsFromContentTypes: z.boolean().default(false),
  multiple: z.boolean().default(false),
  slugifyValues: z.boolean().default(false),
  validation: FieldValidation.optional(),
  group: z.string().min(1).max(60).default("Content"),
  helpText: z.string().max(300).optional(),
  defaultValue: z.boolean().optional(),
  seoRole: z
    .enum(["title", "description", "image", "datePublished", "dateModified", "author", "keywords"])
    .optional(),
  schemaProp: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)?$/)
    .max(80)
    .optional(),
});
// Why: A stripped typo such as "deliver" created the field private with a 200, so unknown keys must be refused.
export const FieldDef = FieldDefShape.strict();
export type FieldDef = z.infer<typeof FieldDef>;

const ContentTypeDefShape = z
  .object({
    name: z.string().regex(/^[A-Z][a-zA-Z0-9]*$/).max(60),
    displayName: z.string().min(1).max(80),
    kind: ContentKind,
    description: z.string().max(300).default(""),
    icon: z.string().max(40).default("file"),
    fields: z.array(FieldDef).max(60),
    schemaType: z.string().max(60).optional(),
    nestedOnly: z.boolean().default(false),
    siteId: z.string().max(80).nullable().optional(),
  });

const withTypeRules = <T extends z.ZodType<{ fields: Array<{ name: string; type: string; seoRole?: string; defaultValue?: boolean }> }>>(schema: T): T =>
  schema
    .refine((t) => t.fields.every((f) => f.defaultValue === undefined || f.type === "boolean"), {
      error: 'defaultValue is only supported on boolean fields, e.g. { "type": "boolean", "defaultValue": true }.',
      path: ["fields"],
    })
    .refine(
      (t) => new Set(t.fields.map((f) => f.name)).size === t.fields.length,
      { error: "Field names must be unique within a content type", path: ["fields"] },
    )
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

export const ContentTypeDef = withTypeRules(ContentTypeDefShape.strict());
export type ContentTypeDef = z.infer<typeof ContentTypeDef>;
const ContentTypeDefStored = withTypeRules(ContentTypeDefShape.extend({ fields: z.array(FieldDefShape) }));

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

export const SEO_FIELD_NAMES: ReadonlySet<string> = new Set(SEO_GROUP.map((f) => f.name));

export function withSeoGroup(def: ContentTypeDef): ContentTypeDef {
  if (def.kind !== "page") return def;
  const fields = def.fields.filter((f) => !SEO_FIELD_NAMES.has(f.name)).concat(SEO_GROUP);
  return { ...def, fields };
}

export function toStoredDefinition(def: ContentTypeDef): ContentTypeDef {
  const { siteId: _scope, ...rest } = def;
  return { ...rest, fields: def.fields.filter((f) => !SEO_FIELD_NAMES.has(f.name)) };
}

// Why: Rows written before a key existed lack it, and response validation does not fill defaults, so an unparsed row gives a 500.
export function parseStoredContentTypeDef(raw: unknown): ContentTypeDef {
  return withSeoGroup(ContentTypeDefStored.parse(raw));
}

export const BlockDisplayOption = z.enum(["automatic", "full", "wide", "narrow"]);
export type BlockDisplayOption = z.infer<typeof BlockDisplayOption>;

export const BlockInstance = z
  .object({
    key: z.string(),
    blockType: z.string(),
    display: BlockDisplayOption.default("automatic"),
    inline: z.record(z.string(), z.unknown()).nullable().default(null),
    ref: z.string().nullable().default(null),
  })
  .refine((b) => (b.inline === null) !== (b.ref === null), {
    error: "A block instance must be either inline or a shared reference, not both/neither.",
  });
export type BlockInstance = z.infer<typeof BlockInstance>;

export const ContentArea = z.array(BlockInstance);
export type ContentArea = z.infer<typeof ContentArea>;

export const ReferenceValue = z.object({
  documentId: z.string(),
  type: z.string().optional(),
});
export type ReferenceValue = z.infer<typeof ReferenceValue>;

// Why: Accepting any object here let foreign rich text formats be stored, and the editor shows those as blank.
export const RichTextDoc = z
  .object({ type: z.literal("doc"), content: z.array(z.record(z.string(), z.unknown())) })
  .loose();
export type RichTextDoc = z.infer<typeof RichTextDoc>;

export type BlockTypeResolver = (name: string) => ContentTypeDef | undefined;

export const MAX_INLINE_DEPTH = 10;

const ASSET_DOCUMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ASSET_DOCUMENT_ID_MESSAGE =
  "must reference the media library by asset documentId, not a URL or file path. " +
  "Get one first: upload the file, or import a stock photo (MCP: upload_asset {url}, or search_stock_images → upload_asset {stockImageId}; " +
  "admin: the image field's Choose button), then send the documentId it returns";

export function dataSchemaFor(
  type: ContentTypeDef,
  strict: boolean,
  blockTypes?: BlockTypeResolver,
): z.ZodType {
  return dataSchemaAtDepth(type, strict, blockTypes, 0);
}

function contentAreaSchemaFor(
  field: FieldDef,
  strict: boolean,
  blockTypes: BlockTypeResolver,
  depth: number,
): z.ZodType {
  return ContentArea.superRefine((blocks, ctx) => {
    if (depth >= MAX_INLINE_DEPTH) return;
    blocks.forEach((b, i) => {
      if (b.inline === null) return;
      const def = blockTypes(b.blockType);
      // Why: The db layer refuses unknown block types with a better message, which an error here would hide.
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
      return RichTextDoc;
    case "boolean":
      return z.boolean();
    case "number":
      return applyNumberValidation(z.number(), f, strict);
    case "datetime": {
      return z.string().refine((v) => v === "" || ISO_8601.test(v), {
        error: 'must be an ISO 8601 date/time (e.g. "2026-05-31T09:00" or "2026-05-31T09:00:00.000Z")',
      });
    }
    case "select": {
      const values = f.options.map((o) => o.value);
      // Why: The installed types are checked in the db layer, so a stale static option list must not refuse a valid value.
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
    shape[f.name] = strict && f.required ? s : s.optional().nullable();
  }
  return z.object(shape).loose();
}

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

export function generalBlockTypes<T extends { kind: string; nestedOnly?: boolean }>(types: T[]): T[] {
  return types.filter((t) => t.kind === "block" && !t.nestedOnly);
}

export function partTypeNames(types: Array<{ name: string; nestedOnly?: boolean }>): Set<string> {
  return new Set(types.filter((t) => t.nestedOnly).map((t) => t.name));
}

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
    .replace(/^-|-$/g, "");
}

const KEY_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareKeys(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return KEY_COLLATOR.compare(scalarToString(a), scalarToString(b));
}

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
  // Why: A pattern with catastrophic backtracking would block the event loop, so an unsafe one is not enforced.
  if (f.validation.pattern && safe(f.validation.pattern)) {
    try {
      s = s.regex(new RegExp(f.validation.pattern));
    } catch {
      // Why: An invalid stored pattern must not crash validation.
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
