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

/**
 * Drizzle schema for Paperboy. Mirrors migrations/0000_init.sql (the SQL is the
 * source of truth for partial indexes + the cv sequence; this file is the typed
 * query surface).
 */

export const contentType = pgTable("content_type", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  kind: text("kind").$type<ContentKind>().notNull(), // page | block | global
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("file"),
  definition: jsonb("definition").notNull(), // full ContentTypeDef
  siteId: text("site_id"), // NULL = shared by every site (migration 0034)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A content-type template (migration 0020): a named, reusable ContentTypeDef
 * recipe. Mirrors `contentType` 1:1 — the template's own name is the content
 * type name `instantiate` materialises by default. Per-instance; content types
 * are shared across sites, so templates are too.
 */
export const typeTemplate = pgTable("type_template", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  kind: text("kind").$type<ContentKind>().notNull(), // page | block | global
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("file"),
  definition: jsonb("definition").notNull(), // full ContentTypeDef (SEO-stripped at write)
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

/**
 * A first-class site (multisite). Content, delivery keys, media and user scopes
 * are partitioned by `site_id`. Migration 0012 backfills all existing data into
 * the fixed 'site_default' site (D3), which is also the column DEFAULT so the
 * single-site write paths keep working untouched. Content types, locales and
 * users are SHARED across sites (D2); each site has its own default locale.
 */
export const DEFAULT_SITE_ID = "site_default";
export const site = pgTable("site", {
  id: text("id").primaryKey(), // nanoid (or the fixed 'site_default')
  slug: text("slug").notNull().unique(), // "default", "brand-a"
  name: text("name").notNull(),
  defaultLocale: text("default_locale").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Per-site setup (migration 0013): the editor preview origin + the page served
  // at "/" for this site. NULL = unset (preview falls back; no start page).
  previewBaseUrl: text("preview_base_url"),
  startPageId: text("start_page_id"),
  // Public-files setup (migration 0021): the PUBLIC origin absolute URLs are
  // built against (sitemap/robots/llms) — distinct from previewBaseUrl, which
  // may point at staging — plus the editor-controlled file config
  // (SeoFilesConfig in @paperboy/shared).
  canonicalBaseUrl: text("canonical_base_url"),
  seoFiles: jsonb("seo_files").notNull().default({}),
  // Migration 0031: how the frontend prefixes locales in URLs ('always' |
  // 'except-default') — LocalePrefix in @paperboy/shared.
  localePrefix: text("locale_prefix").$type<LocalePrefix>().notNull().default("always"),
  /** A/B privacy mode (migration 0033): 'cookieless' | 'consent'. */
  experimentMode: text("experiment_mode").$type<ExperimentMode>().notNull().default("cookieless"),
  experimentWarnDays: integer("experiment_warn_days").notNull().default(30),
});

export const contentItem = pgTable(
  "content_item",
  {
    id: serial("id").primaryKey(), // internal PK, never exposed externally
    documentId: text("document_id").notNull().unique(), // canonical, invariant
    type: text("type").notNull(),
    kind: text("kind").$type<ContentKind>().notNull(), // page | block | global
    parentId: text("parent_id"), // -> content_item.document_id (tree)
    sortIndex: integer("sort_index").notNull().default(0),
    /** How this node orders ITS CHILDREN: 'manual' (tree order) or a computed
     *  rule ('name' | 'createdAt' | 'data.<field>', '-' prefix = descending). */
    childSort: text("child_sort").notNull().default("manual"),
    /** Top-level section this item belongs to (for object-level scope/RBAC). */
    sectionId: text("section_id"),
    /** Owning site (multisite partition). Children inherit the parent's site. */
    siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
    /** Asset-pane folder for shared blocks (null = root/unfiled). Pages/globals stay null. */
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
    // Live rows only (migration 0027): the tree and every broad scan filter on these.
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
    status: text("status").$type<"draft" | "published">().notNull(), // draft | published
    isCurrentPublished: boolean("is_current_published").notNull().default(false),
    versionNumber: integer("version_number").notNull(),
    name: text("name").notNull(),
    slug: text("slug"),
    displayInNav: boolean("display_in_nav").notNull().default(true),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    cv: bigint("cv", { mode: "number" }).notNull().default(0),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // When this version went live, and when its variant first did (migration 0037;
    // set on promotion, NULL on drafts). See dateKeysOf in @paperboy/shared.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    firstPublishedAt: timestamp("first_published_at", { withTimezone: true }),
    comment: text("comment"),
    // Scheduled publish: timed go-live (publish_at, on a draft) + expiry (expire_at).
    publishAt: timestamp("publish_at", { withTimezone: true }),
    expireAt: timestamp("expire_at", { withTimezone: true }),
    // Agent provenance: which surface wrote this version ("mcp" | "web"; NULL = pre-feature).
    createdVia: text("created_via").$type<"mcp" | "agent" | "web">(),
    // Agent-written drafts carry a review flag until a human edits or approves.
    needsReview: boolean("needs_review").notNull().default(false),
    // Optimistic-concurrency token: bumped on every in-place draft write, so a
    // save from a stale snapshot can be refused instead of clobbering (0016).
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    index("content_version_doc_locale_idx").on(t.documentId, t.locale),
    index("content_version_status_idx").on(t.status),
    index("content_version_slug_idx").on(t.slug),
  ],
);

/** Reverse-lookup / integrity: which content references which (per version). */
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
  // Stock-image imports: provider attribution (NULL for normal uploads).
  sourceMeta: jsonb("source_meta").$type<AssetSourceMeta>(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Per-site media (D2): assets belong to one site, no cross-brand leakage.
  siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
  // Asset-pane folder (null = root/unfiled). References a kind='media' folder.
  folderId: text("folder_id"),
});

/**
 * Asset-pane folders — nested, per-site organization for the Media and
 * Shared-blocks libraries (migration 0014). `kind` ('media' | 'block') keeps the
 * two trees separate; `parentId` (null = root) nests folders like the page tree.
 * Items point back via `asset.folderId` / `contentItem.folderId`.
 */
export const folder = pgTable(
  "folder",
  {
    id: serial("id").primaryKey(),
    documentId: text("document_id").notNull().unique(),
    kind: text("kind").$type<FolderKind>().notNull(), // media | block
    parentId: text("parent_id"), // -> folder.document_id (null = root)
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
  id: text("id").primaryKey(), // nanoid
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Two-factor (TOTP). Secret is AES-GCM encrypted at rest; backupCodes are sha-256 hashes.
  totpSecret: text("totp_secret"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  backupCodes: jsonb("backup_codes").$type<string[]>(),
  // Last accepted TOTP time-step — a code with step <= this is a replay (M12).
  lastTotpStep: bigint("last_totp_step", { mode: "number" }),
});

export const userRole = pgTable(
  "user_role",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    role: text("role").$type<RoleName>().notNull(), // Admin | Editor | Author | Viewer
    /** The one site this role applies in (migration 0032); NULL = every site. */
    siteId: text("site_id"),
  },
  (t) => [
    uniqueIndex("user_role_uq").on(t.userId, t.role, sql`coalesce(${t.siteId}, '')`),
    index("user_role_site_idx").on(t.siteId),
  ],
);

/** Section scopes for object-level authorization (empty = site-wide). */
export const userScope = pgTable(
  "user_scope",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    sectionId: text("section_id").notNull(), // a top-level content_item.document_id
    siteId: text("site_id").notNull().default(DEFAULT_SITE_ID), // scope is per-site
  },
  (t) => [
    uniqueIndex("user_scope_uq").on(t.userId, t.siteId, t.sectionId),
  ],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(), // sha-256 hash of the opaque cookie token
    userId: text("user_id").notNull(),
    csrfToken: text("csrf_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("session_user_idx").on(t.userId), // migration 0027
  ],
);

export const deliveryKey = pgTable("delivery_key", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull().unique(), // sha-256 of the key
  keyPrefix: text("key_prefix").notNull(), // pk_live_ / prv_
  type: text("type").$type<"public" | "preview">().notNull(), // public | preview
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  // Per-site keys (D1): a delivery key sees only its own site's content.
  siteId: text("site_id").notNull().default(DEFAULT_SITE_ID),
});

export const mcpToken = pgTable("mcp_token", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(), // sha-256 of the token
  tokenPrefix: text("token_prefix").notNull().default("mcp_"),
  userId: text("user_id").notNull(), // -> users.id; the token authenticates AS this user
  // NULL = every site. A value confines the token — and any agent holding it —
  // to that one site, mirroring delivery_key.site_id (D1).
  siteId: text("site_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/**
 * OAuth for the remote MCP server (migration 0029). A grant is one consented
 * connection — a client acting AS a user, confined to one site or (NULL) every
 * site, the same cap an mcp_token carries. Tokens are stored sha-256 hashed.
 */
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

/** A short-lived upload link (MCP `create_upload_link`): acts as its user, in its site. */
export const uploadLink = pgTable("upload_link", {
  tokenHash: text("token_hash").primaryKey(), // sha-256 of the token
  userId: text("user_id").notNull(),
  siteId: text("site_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A redirect rule (migration 0031) — see packages/db/src/redirects.ts. */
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

/** A path that answered 404 on the frontend, aggregated (migration 0031). */
export const notFoundPath = pgTable("not_found_path", {
  siteId: text("site_id").notNull(),
  path: text("path").notNull(),
  hits: integer("hits").notNull().default(0),
  firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
});

/** An A/B experiment on one content area (migration 0033). */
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

/** Exposures and conversions per version per day — counts only. */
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
    /** The site the action happened in (migration 0032); NULL = instance-wide. */
    siteId: text("site_id"),
  },
  (t) => [
    index("audit_log_site_idx").on(t.siteId),
    // Migration 0027: the Settings → Audit filters and the retention sweep.
    index("audit_log_document_idx").on(t.documentId),
    index("audit_log_actor_idx").on(t.actorUserId),
    index("audit_log_ts_idx").on(t.ts),
  ],
);

/** Outbound webhook subscriptions — HMAC-signed POST on publish/unpublish. */
export const webhook = pgTable("webhook", {
  id: serial("id").primaryKey(),
  /** The site this subscription belongs to (migration 0023). Events are
   *  dispatched per site, so one brand's hook never sees another's data. */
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

/**
 * Visitor answers to a CMS-authored form (migration 0022).
 *
 * Not content: write-once, never edited, permission-gated separately
 * (`submission.read`) and deleted on a schedule. `fieldSnapshot` freezes each
 * field's label and kind as answered so renaming a label can't rewrite history,
 * and `expiresAt` is what the retention sweeper acts on.
 */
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

/**
 * Form notification emails, queued in the submission's own transaction
 * (migration 0039, issue #186). No message body is stored: it is rendered from
 * the submission on every attempt, and the row cascades away with it.
 */
export const mailDelivery = pgTable("mail_delivery", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // submission | digest
  submissionId: text("submission_id"), // null for a digest
  siteId: text("site_id").notNull(),
  formId: text("form_id").notNull(),
  formName: text("form_name").notNull(),
  recipients: text("recipients").notNull(), // the form's notifyEmail when queued
  status: text("status").notNull().default("pending"), // pending | sending | sent | failed | suppressed
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  digestHour: timestamp("digest_hour", { withTimezone: true }), // digest: the hour it summarises
  lastError: text("last_error"),
  providerId: text("provider_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
});

/** Site-wide key/value settings (e.g. the start page served at "/"). */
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
