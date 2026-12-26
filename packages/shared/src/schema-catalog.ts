import { z } from "zod";
import { FieldType, type FieldDef } from "./content-types.js";

export const CREATIVE_WORK_TYPES: ReadonlySet<string> = new Set([
  "WebPage",
  "WebSite",
  "Article",
  "BlogPosting",
  "NewsArticle",
  "TechArticle",
  "ScholarlyArticle",
  "Report",
  "Blog",
  "CollectionPage",
  "AboutPage",
  "ContactPage",
  "ItemPage",
  "ProfilePage",
  "SearchResultsPage",
  "FAQPage",
  "QAPage",
  "MediaGallery",
  "Recipe",
  "HowTo",
  "Review",
]);

export function isCreativeWorkType(schemaType: string): boolean {
  return CREATIVE_WORK_TYPES.has(schemaType);
}

export const SCHEMA_WRAPPER_TYPES: Record<string, string> = {
  offers: "Offer",
  brand: "Brand",
  location: "Place",
  address: "PostalAddress",
  geo: "GeoCoordinates",
  organizer: "Organization",
  performer: "Person",
  hiringOrganization: "Organization",
  aggregateRating: "AggregateRating",
  parentOrganization: "Organization",
  acceptedAnswer: "Answer",
};

export const SCHEMA_LIST_PROPS: ReadonlySet<string> = new Set(["sameAs", "knowsAbout", "keywords"]);

export const SEO_CONVENTION: Record<string, string[]> = {
  title: ["title", "heading", "headline", "name"],
  description: ["summary", "excerpt", "description", "lead", "subtitle", "intro"],
  image: ["image", "heroimage", "leadimage", "coverimage", "featuredimage", "thumbnail"],
  datePublished: ["publishdate", "publisheddate", "publishedat", "datepublished", "date"],
  author: ["author", "byline", "writtenby"],
  keywords: ["tags", "keywords", "topics"],
};

export function pageDates(
  fields: FieldDef[],
  data: Record<string, unknown>,
  sys: { createdAt: Date; firstPublishedAt: Date | null; publishedAt: Date | null },
): { createdAt: string; publishedAt: string | null; modifiedAt: string | null } {
  return {
    createdAt: sys.createdAt.toISOString(),
    publishedAt: declaredDate(fields, "datePublished", data) ?? sys.firstPublishedAt?.toISOString() ?? null,
    modifiedAt: declaredDate(fields, "dateModified", data) ?? sys.publishedAt?.toISOString() ?? null,
  };
}

function declaredDate(fields: FieldDef[], role: "datePublished" | "dateModified", data: Record<string, unknown>): string | null {
  const names = SEO_CONVENTION[role] ?? [];
  const tagged = fields.filter((f) => f.seoRole === role);
  for (const f of [...tagged, ...fields.filter((x) => names.includes(x.name.toLowerCase()))]) {
    const v = data[f.name];
    if (typeof v === "string" && v.trim() && !Number.isNaN(Date.parse(v))) return v;
  }
  return null;
}

export function dateSortKey(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

export type SeoRole = NonNullable<FieldDef["seoRole"]>;

export function seoRoleEligible(role: SeoRole, t: FieldType): boolean {
  if (role === "image") return t === "image";
  if (role === "datePublished" || role === "dateModified") return t === "datetime";
  return t === "text" || t === "markdown" || t === "richtext" || t === "select";
}

export interface SchemaFieldSuggestion {
  prop: string;
  required: boolean;
  field: {
    name: string;
    displayName: string;
    type: FieldType;
    localized?: boolean;
    seoRole?: SeoRole;
    schemaProp?: string;
    helpText?: string;
  };
}

const TITLE: SchemaFieldSuggestion = {
  prop: "name / headline",
  required: true,
  field: { name: "title", displayName: "Title", type: "text", localized: true, seoRole: "title" },
};
const DESCRIPTION: SchemaFieldSuggestion = {
  prop: "description",
  required: false,
  field: { name: "summary", displayName: "Summary", type: "text", localized: true, seoRole: "description", helpText: "Shown in list pages and search snippets." },
};
const IMAGE = (required: boolean): SchemaFieldSuggestion => ({
  prop: "image",
  required,
  field: { name: "image", displayName: "Image", type: "image", seoRole: "image" },
});

const ARTICLE_LIKE: SchemaFieldSuggestion[] = [
  TITLE,
  DESCRIPTION,
  IMAGE(true),
  { prop: "datePublished", required: true, field: { name: "publishDate", displayName: "Publish date", type: "datetime", seoRole: "datePublished" } },
  { prop: "author", required: true, field: { name: "author", displayName: "Author", type: "text", seoRole: "author" } },
];
const PAGE_BASICS: SchemaFieldSuggestion[] = [
  { ...TITLE, field: { ...TITLE.field, name: "heading", displayName: "Heading" } },
  DESCRIPTION,
  IMAGE(false),
];

export const SCHEMA_FIELD_CATALOG: Record<string, SchemaFieldSuggestion[]> = {
  WebPage: PAGE_BASICS,
  CollectionPage: PAGE_BASICS,
  AboutPage: PAGE_BASICS,
  ContactPage: PAGE_BASICS,
  FAQPage: PAGE_BASICS,
  Article: ARTICLE_LIKE,
  BlogPosting: ARTICLE_LIKE,
  NewsArticle: ARTICLE_LIKE,
  Product: [
    TITLE,
    DESCRIPTION,
    IMAGE(true),
    { prop: "brand", required: false, field: { name: "brand", displayName: "Brand", type: "text", schemaProp: "brand" } },
    { prop: "sku", required: false, field: { name: "sku", displayName: "SKU", type: "text", schemaProp: "sku" } },
    { prop: "offers.price", required: true, field: { name: "price", displayName: "Price", type: "number", schemaProp: "offers.price" } },
    { prop: "offers.priceCurrency", required: true, field: { name: "priceCurrency", displayName: "Price currency", type: "text", schemaProp: "offers.priceCurrency", helpText: "ISO 4217, e.g. NOK" } },
  ],
  Event: [
    TITLE,
    DESCRIPTION,
    IMAGE(false),
    { prop: "startDate", required: true, field: { name: "startDate", displayName: "Start date", type: "datetime", schemaProp: "startDate" } },
    { prop: "endDate", required: false, field: { name: "endDate", displayName: "End date", type: "datetime", schemaProp: "endDate" } },
    { prop: "location", required: true, field: { name: "location", displayName: "Location", type: "text", schemaProp: "location" } },
  ],
};

export interface SchemaFieldGap {
  suggestion: SchemaFieldSuggestion;
  coveredBy: string | null;
  tagField: string | null;
}

export function resolveSchemaSuggestions(
  suggestions: SchemaFieldSuggestion[],
  fields: Pick<FieldDef, "name" | "type" | "seoRole" | "schemaProp">[],
): SchemaFieldGap[] {
  return suggestions.map((suggestion) => {
    const want = suggestion.field;
    let coveredBy: string | null = null;
    if (want.seoRole) {
      const role = want.seoRole;
      const tagged = fields.find((f) => f.seoRole === role);
      const conventional = fields.find(
        (f) => (SEO_CONVENTION[role] ?? []).includes(f.name.toLowerCase()) && seoRoleEligible(role, f.type),
      );
      coveredBy = tagged?.name ?? conventional?.name ?? null;
    } else if (want.schemaProp) {
      coveredBy = fields.find((f) => f.schemaProp === want.schemaProp)?.name ?? null;
    }
    const tagField = coveredBy
      ? null
      : (fields.find(
          (f) =>
            f.name.toLowerCase() === want.name.toLowerCase() &&
            (want.seoRole ? seoRoleEligible(want.seoRole, f.type) : f.type === want.type),
        )?.name ?? null);
    return { suggestion, coveredBy, tagField };
  });
}

export function schemaFieldGaps(
  schemaType: string,
  fields: Pick<FieldDef, "name" | "type" | "seoRole" | "schemaProp">[],
): SchemaFieldGap[] | null {
  const catalog = SCHEMA_FIELD_CATALOG[schemaType];
  return catalog ? resolveSchemaSuggestions(catalog, fields) : null;
}

export const AiSchemaFieldSuggestions = z
  .array(
    z.object({
      prop: z.string().min(1).max(80),
      required: z.boolean().default(false),
      field: z.object({
        name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).max(60),
        displayName: z.string().min(1).max(80),
        type: FieldType,
        localized: z.boolean().optional(),
        seoRole: z.enum(["title", "description", "image", "datePublished", "dateModified", "author", "keywords"]).optional(),
        schemaProp: z
          .string()
          .regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)?$/)
          .max(80)
          .optional(),
        helpText: z.string().max(300).optional(),
      }),
    }),
  )
  .min(1)
  .max(12);
