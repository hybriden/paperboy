import type {
  AssetSourceMeta,
  ContentKind,
  ExperimentArmKey,
  ExperimentMode,
  ExperimentStatus,
  FolderKind,
  LocalePrefix,
  RedirectOrigin,
  RedirectStatus,
  RoleName,
} from "@paperboy/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const contentType = pgTable("content_type", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  kind: text("kind").$type<ContentKind>().notNull(),
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("file"),
  definition: jsonb("definition").notNull(),
  siteId: text("site_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const typeTemplate = pgTable("type_template", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  kind: text("kind").$type<ContentKind>().notNull(),
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("file"),
  definition: jsonb("definition").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const locale = pgTable("locale", {
  code: text("code").primaryKey(),
  displayName: text("display_name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  fallbackLocaleCode: text("fallback_locale_code"),
  sortIndex: integer("sort_index").notNull().default(0),
});

export const DEFAULT_SITE_ID = "site_default";
export const site = pgTable("site", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  defaultLocale: text("default_locale").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  previewBaseUrl: text("preview_base_url"),
  startPageId: text("start_page_id"),
  canonicalBaseUrl: text("canonical_base_url"),
  seoFiles: jsonb("seo_files").notNull().default({}),
  localePrefix: text("locale_prefix").$type<LocalePrefix>().notNull().default("always"),
  experimentMode: text("experiment_mode").$type<ExperimentMode>().notNull().default("cookieless"),
  experimentWarnDays: integer("experiment_warn_days").notNull().default(30),
});

export const contentItem = pgTable(
  "content_item",
  {
    id: serial("id").primaryKey(),
    documentId: text("document_id").notNull().unique(),
    type: text("type").notNull(),
    kind: text("kind").$type<ContentKind>().notNull(),
    parentId: text("parent_id"),
    sortIndex: integer("sort_index").notNull().default(0),
    childSort: text("child_sort").notNull().default("manual"),
    sectionId: text("section_id"),
    siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
    folderId: text("folder_id"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("content_item_parent_idx").on(t.parentId),
    index("content_item_type_idx").on(t.type),
    index("content_item_section_idx").on(t.sectionId),
    index("content_item_site_idx").on(t.siteId),
    index("content_item_folder_idx").on(t.folderId),
    index("content_item_site_parent_live_idx").on(t.siteId, t.parentId).where(sql`deleted_at IS NULL`),
    index("content_item_site_kind_live_idx").on(t.siteId, t.kind).where(sql`deleted_at IS NULL`),
  ],
);

export const contentVersion = pgTable(
  "content_version",
  {
    id: serial("id").primaryKey(),
    documentId: text("document_id").notNull(),
    locale: text("locale").notNull(),
    status: text("status").$type<"draft" | "published">().notNull(),
    isCurrentPublished: boolean("is_current_published").notNull().default(false),
    versionNumber: integer("version_number").notNull(),
    name: text("name").notNull(),
    slug: text("slug"),
    displayInNav: boolean("display_in_nav").notNull().default(true),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    cv: bigint("cv", { mode: "number" }).notNull().default(0),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    firstPublishedAt: timestamp("first_published_at", { withTimezone: true }),
    comment: text("comment"),
    publishAt: timestamp("publish_at", { withTimezone: true }),
    expireAt: timestamp("expire_at", { withTimezone: true }),
    createdVia: text("created_via").$type<"mcp" | "agent" | "web">(),
    needsReview: boolean("needs_review").notNull().default(false),
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    index("content_version_doc_locale_idx").on(t.documentId, t.locale),
    index("content_version_status_idx").on(t.status),
    index("content_version_slug_idx").on(t.slug),
  ],
);

export const contentReference = pgTable(
  "content_reference",
  {
    id: serial("id").primaryKey(),
    fromDocumentId: text("from_document_id").notNull(),
    fromLocale: text("from_locale").notNull(),
    toDocumentId: text("to_document_id").notNull(),
    toType: text("to_type").notNull(),
    fieldName: text("field_name").notNull(),
  },
  (t) => [
    index("content_reference_from_idx").on(t.fromDocumentId, t.fromLocale),
    index("content_reference_to_idx").on(t.toDocumentId),
  ],
);

export const asset = pgTable("asset", {
  id: serial("id").primaryKey(),
  documentId: text("document_id").notNull().unique(),
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  url: text("url").notNull(),
  alt: text("alt").notNull().default(""),
  sourceMeta: jsonb("source_meta").$type<AssetSourceMeta>(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
  folderId: text("folder_id"),
});

export const folder = pgTable(
  "folder",
  {
    id: serial("id").primaryKey(),
    documentId: text("document_id").notNull().unique(),
    kind: text("kind").$type<FolderKind>().notNull(),
    parentId: text("parent_id"),
    name: text("name").notNull(),
    siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("folder_site_kind_parent_idx").on(t.siteId, t.kind, t.parentId),
  ],
);

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  totpSecret: text("totp_secret"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  backupCodes: jsonb("backup_codes").$type<string[]>(),
  lastTotpStep: bigint("last_totp_step", { mode: "number" }),
});

export const userRole = pgTable(
  "user_role",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    role: text("role").$type<RoleName>().notNull(),
    siteId: text("site_id"),
  },
  (t) => [
    uniqueIndex("user_role_uq").on(t.userId, t.role, sql`coalesce(${t.siteId}, '')`),
    index("user_role_site_idx").on(t.siteId),
  ],
);

export const userScope = pgTable(
  "user_scope",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    sectionId: text("section_id").notNull(),
    siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
  },
  (t) => [
    uniqueIndex("user_scope_uq").on(t.userId, t.siteId, t.sectionId),
  ],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    csrfToken: text("csrf_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("session_user_idx").on(t.userId),
  ],
);

export const deliveryKey = pgTable("delivery_key", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  keyPrefix: text("key_prefix").notNull(),
  type: text("type").$type<"public" | "preview">().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
});

export const mcpToken = pgTable("mcp_token", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  tokenPrefix: text("token_prefix").notNull().default("mcp_"),
  userId: text("user_id").notNull(),
  siteId: text("site_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const oauthClient = pgTable("oauth_client", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  clientSecretHash: text("client_secret_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const oauthCode = pgTable("oauth_code", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  siteId: text("site_id"),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  grantId: integer("grant_id"),
});

export const oauthGrant = pgTable("oauth_grant", {
  id: serial("id").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  siteId: text("site_id"),
  resource: text("resource").notNull(),
  accessTokenHash: text("access_token_hash").notNull().unique(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
  refreshTokenHash: text("refresh_token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const uploadLink = pgTable("upload_link", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull(),
  siteId: text("site_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const redirect = pgTable(
  "redirect",
  {
    id: serial("id").primaryKey(),
    siteId: text("site_id").notNull(),
    sourcePath: text("source_path").notNull(),
    matchType: text("match_type").$type<"exact" | "prefix">().notNull().default("exact"),
    targetDocumentId: text("target_document_id"),
    targetLocale: text("target_locale"),
    targetPath: text("target_path"),
    statusCode: integer("status_code").$type<RedirectStatus>().notNull().default(301),
    keepQuery: boolean("keep_query").notNull().default(true),
    origin: text("origin").$type<RedirectOrigin>().notNull().default("manual"),
    note: text("note"),
    hits: integer("hits").notNull().default(0),
    lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("redirect_site_source_idx").on(t.siteId, t.sourcePath),
    index("redirect_target_doc_idx").on(t.targetDocumentId),
  ],
);

export const notFoundPath = pgTable("not_found_path", {
  siteId: text("site_id").notNull(),
  path: text("path").notNull(),
  hits: integer("hits").notNull().default(0),
  firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
});

export const experiment = pgTable(
  "experiment",
  {
    id: serial("id").primaryKey(),
    siteId: text("site_id").notNull(),
    documentId: text("document_id").notNull(),
    locale: text("locale").notNull(),
    area: text("area").notNull(),
    name: text("name").notNull(),
    hypothesis: text("hypothesis"),
    status: text("status").$type<ExperimentStatus>().notNull().default("draft"),
    goal: text("goal").notNull().default("form"),
    baselineRate: doublePrecision("baseline_rate"),
    mde: doublePrecision("mde"),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    winner: text("winner"),
    cv: bigint("cv", { mode: "number" }).notNull().default(0),
    needsReview: boolean("needs_review").notNull().default(false),
    createdBy: text("created_by"),
    createdVia: text("created_via"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("experiment_site_status_idx").on(t.siteId, t.status),
    index("experiment_document_idx").on(t.documentId),
  ],
);

export const experimentArm = pgTable("experiment_arm", {
  experimentId: integer("experiment_id").notNull(),
  key: text("key").$type<ExperimentArmKey>().notNull(),
  label: text("label"),
  weight: integer("weight").notNull().default(50),
  blocks: jsonb("blocks").$type<unknown[]>(),
});

export const experimentStat = pgTable("experiment_stat", {
  experimentId: integer("experiment_id").notNull(),
  arm: text("arm").notNull(),
  day: date("day", { mode: "string" }).notNull(),
  exposures: integer("exposures").notNull().default(0),
  conversions: integer("conversions").notNull().default(0),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    actorUserId: text("actor_user_id"),
    action: text("action").notNull(),
    documentId: text("document_id"),
    locale: text("locale"),
    ip: text("ip"),
    detail: jsonb("detail"),
    siteId: text("site_id"),
  },
  (t) => [
    index("audit_log_site_idx").on(t.siteId),
    index("audit_log_document_idx").on(t.documentId),
    index("audit_log_actor_idx").on(t.actorUserId),
    index("audit_log_ts_idx").on(t.ts),
  ],
);

export const webhook = pgTable("webhook", {
  id: serial("id").primaryKey(),
  siteId: text("site_id").notNull().default("site_default"),
  name: text("name").notNull(),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: jsonb("events").$type<string[]>().notNull().default([]),
  active: boolean("active").notNull().default(true),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastStatus: integer("last_status"),
  lastAt: timestamp("last_at", { withTimezone: true }),
});

export const formSubmission = pgTable(
  "form_submission",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    submissionId: text("submission_id").notNull().unique(),
    siteId: text("site_id").notNull(),
    formId: text("form_id").notNull(),
    formCv: bigint("form_cv", { mode: "number" }).notNull().default(0),
    locale: text("locale").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull(),
    fieldSnapshot: jsonb("field_snapshot").$type<{ name: string; label: string; kind: string }[]>().notNull().default([]),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    index("form_submission_form_idx").on(t.formId, t.createdAt),
    index("form_submission_site_idx").on(t.siteId, t.createdAt),
  ],
);

export const mailDelivery = pgTable("mail_delivery", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  submissionId: text("submission_id"),
  siteId: text("site_id").notNull(),
  formId: text("form_id").notNull(),
  formName: text("form_name").notNull(),
  recipients: text("recipients").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  digestHour: timestamp("digest_hour", { withTimezone: true }),
  lastError: text("last_error"),
  providerId: text("provider_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
});

export const siteSetting = pgTable("site_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    id: serial("id").primaryKey(),
    webhookId: integer("webhook_id").notNull(),
    event: text("event").notNull(),
    status: integer("status"),
    error: text("error"),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("webhook_delivery_hook_idx").on(t.webhookId),
  ],
);
