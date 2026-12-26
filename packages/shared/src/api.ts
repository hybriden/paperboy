import { DeliveryExperiment } from "./experiments.js";
import { z } from "zod";
import { BlockDisplayOption, ContentKind } from "./content-types.js";
import { AssetSourceMeta } from "./stock.js";

export const ContentStatus = z.enum(["draft", "published"]);
export type ContentStatus = z.infer<typeof ContentStatus>;

export const Locale = z.object({
  code: z.string(),
  displayName: z.string(),
  isDefault: z.boolean(),
  enabled: z.boolean(),
  fallbackLocaleCode: z.string().nullable(),
});
export type Locale = z.infer<typeof Locale>;

export const ChildSort = z.string().regex(/^(manual|-?(name|createdAt|publishedAt|modifiedAt|data\.[A-Za-z][A-Za-z0-9_]*))$/, {
  error:
    'childSort must be "manual", "name", "createdAt" (made in the CMS), "publishedAt" (first published), "modifiedAt" (last published change) or "data.<field>" — prefix "-" for descending, e.g. "-publishedAt" (newest first) or "-data.publishDate" (by that field)',
});
export type ChildSort = z.infer<typeof ChildSort>;

export const VariantStates = z.record(
  z.string(),
  z.object({
    status: ContentStatus,
    hasUnpublishedChanges: z.boolean(),
  }),
);
export type VariantStates = z.infer<typeof VariantStates>;

export const TreeNode = z.object({
  documentId: z.string(),
  type: z.string(),
  kind: ContentKind,
  parentId: z.string().nullable(),
  sortIndex: z.number(),
  childSort: ChildSort,
  name: z.string(),
  locales: VariantStates,
  hasChildren: z.boolean(),
});
export type TreeNode = z.infer<typeof TreeNode>;

export const ContentDetail = z.object({
  documentId: z.string(),
  type: z.string(),
  kind: ContentKind,
  parentId: z.string().nullable(),
  sortIndex: z.number(),
  locale: z.string(),
  status: ContentStatus,
  hasUnpublishedChanges: z.boolean(),
  versionNumber: z.number(),
  name: z.string(),
  slug: z.string().nullable(),
  urlPath: z.string().nullable(),
  displayInNav: z.boolean(),
  data: z.record(z.string(), z.unknown()),
  publishAt: z.string().nullable(),
  expireAt: z.string().nullable(),
  updatedAt: z.string(),
  updatedBy: z.string().nullable(),
  updatedVia: z.enum(["mcp", "agent", "web"]).nullable(),
  needsReview: z.boolean(),
  revision: z.number(),
});
export type ContentDetail = z.infer<typeof ContentDetail>;

export const BlockSummary = z.object({
  documentId: z.string(),
  type: z.string(),
  name: z.string(),
  locales: VariantStates,
  folderId: z.string().nullable(),
});
export type BlockSummary = z.infer<typeof BlockSummary>;

export const PageSummary = z.object({
  documentId: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  type: z.string(),
  locales: VariantStates,
});
export type PageSummary = z.infer<typeof PageSummary>;

export const Asset = z.object({
  documentId: z.string(),
  filename: z.string(),
  mime: z.string(),
  size: z.number(),
  url: z.string(),
  alt: z.string(),
  sourceMeta: AssetSourceMeta.nullable(),
  createdAt: z.string(),
  folderId: z.string().nullable(),
});
export type Asset = z.infer<typeof Asset>;

export const FolderKind = z.enum(["media", "block"]);
export type FolderKind = z.infer<typeof FolderKind>;

export const Folder = z.object({
  documentId: z.string(),
  kind: FolderKind,
  parentId: z.string().nullable(),
  name: z.string(),
  createdAt: z.string(),
});
export type Folder = z.infer<typeof Folder>;

export const CreateFolderRequest = z.object({
  kind: FolderKind,
  parentId: z.string().nullable().optional(),
  name: z.string().min(1).max(120),
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequest>;

export const UpdateFolderRequest = z.object({
  name: z.string().min(1).max(120).optional(),
  parentId: z.string().nullable().optional(),
});
export type UpdateFolderRequest = z.infer<typeof UpdateFolderRequest>;

export const SetFolderRequest = z.object({ folderId: z.string().nullable() });
export type SetFolderRequest = z.infer<typeof SetFolderRequest>;

export const CreateContentRequest = z.object({
  type: z.string().optional(),
  parentId: z.string().nullable().default(null),
  locale: z.string(),
  name: z.string().min(1),
  allowTypeMismatch: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  slug: z.string().optional(),
  allowLanguageMismatch: z.boolean().optional(),
});
export type CreateContentRequest = z.infer<typeof CreateContentRequest>;

export const UpdateContentRequest = z.object({
  name: z.string().min(1).optional(),
  slug: z.string().nullable().optional(),
  displayInNav: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()),
  merge: z.boolean().optional(),
  revision: z.number().int().nonnegative().optional(),
  allowLanguageMismatch: z.boolean().optional(),
});
export type UpdateContentRequest = z.infer<typeof UpdateContentRequest>;

export const DeliverySeo = z.object({
  title: z.string(),
  description: z.string().nullable(),
  canonicalPath: z.string().nullable(),
  robots: z.string(),
  og: z.object({
    title: z.string(),
    description: z.string().nullable(),
    type: z.string(),
    image: z.object({ url: z.string(), alt: z.string() }).nullable(),
    siteName: z.string().nullable(),
  }),
  twitter: z.object({ card: z.string() }),
  jsonLd: z.record(z.string(), z.unknown()),
  jsonLdParts: z.array(z.record(z.string(), z.unknown())).optional(),
  breadcrumb: z.array(z.object({ name: z.string(), urlPath: z.string().nullable() })),
});
export type DeliverySeo = z.infer<typeof DeliverySeo>;

export const DeliveryFormField = z.object({
  kind: z.enum(["text", "email", "textarea", "number", "date", "select", "radio", "checkbox", "consent", "static"]),
  name: z.string(),
  label: z.string(),
  required: z.boolean(),
  helpText: z.string().optional(),
  placeholder: z.string().optional(),
  errorMessage: z.string().optional(),
  rows: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  heading: z.string().optional(),
  text: z.unknown().optional(),
});

export const DeliveryFormSpec = z.object({
  title: z.string(),
  intro: z.unknown().optional(),
  fields: z.array(DeliveryFormField),
  submitLabel: z.string(),
  confirmation: z.enum(["message", "redirect"]),
  confirmationText: z.unknown().optional(),
  redirectTo: z.object({ href: z.string(), text: z.string().optional() }).nullable().optional(),
  turnstile: z.boolean(),
  honeypotField: z.string(),
  minFillMs: z.number(),
});
export type DeliveryFormSpec = z.infer<typeof DeliveryFormSpec>;

export const DeliveryContent = z.object({
  documentId: z.string(),
  type: z.string(),
  kind: z.enum(["page", "block", "global"]),
  locale: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  urlPath: z.string().nullable(),
  cv: z.number(),
  data: z.record(z.string(), z.unknown()),
  fieldTypes: z.record(z.string(), z.string()),
  seo: DeliverySeo.nullable(),
  jsonLd: z.record(z.string(), z.unknown()).optional(),
  form: DeliveryFormSpec.optional(),
  experiments: z.array(DeliveryExperiment).optional(),
});
export type DeliveryContent = z.infer<typeof DeliveryContent>;

export { BlockDisplayOption };
