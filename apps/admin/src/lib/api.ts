import type {
  AiResult,
  ArmResult,
  Asset,
  BlockInstance,
  ExperimentMode,
  ExperimentStatus,
  ExperimentVerdict,
  BlockSummary,
  ContentDetail,
  ContentTypeDef,
  Folder,
  FolderKind,
  Locale,
  PageSummary,
  RoleName,
  SessionUser,
  StockSearchResult,
  TreeNode,
  AiConfigStatus,
  AiProvider,
  AiReasoningEffort,
  AiTask,
  DashboardOut,
  DeliveryKeyRow,
  FormListRow,
  MailProvider,
  MailStatus,
  ManagedUserRow,
  McpTokenRow,
  RedirectOut,
  RedirectTargetOut,
  RedirectStatus,
  SeoFilesConfig,
  SiteOut,
  StockConfigStatus,
  SubmissionRow,
  WebhookRow,
} from "@paperboy/shared";

import { isOneOf, isRecord, isString, parseJson } from "./narrow.js";

export type ManagedUser = ManagedUserRow;
export type { DeliveryKeyRow, WebhookRow };
export interface AuditRow {
  id: number;
  ts: string;
  actorUserId: string | null;
  actorName: string | null;
  action: string;
  documentId: string | null;
  locale: string | null;
  ip: string | null;
  detail: unknown;
}
export interface TrashRow {
  documentId: string;
  type: string;
  kind: string;
  name: string;
  deletedAt: string;
}
export type FormRow = FormListRow;
export type { SubmissionRow };
export interface VersionDetail {
  id: number;
  versionNumber: number;
  status: "draft" | "published";
  isCurrentPublished: boolean;
  name: string;
  slug: string | null;
  displayInNav: boolean;
  data: Record<string, unknown>;
  createdAt: string;
  createdBy: string | null;
}
export type AiProviderName = AiProvider;
export type AiReasoningEffortName = AiReasoningEffort;
export type MailProviderName = MailProvider;
export type { AiConfigStatus, MailStatus, StockConfigStatus };
export interface SearchResult {
  documentId: string;
  type: string;
  kind: "page" | "block" | "global";
  name: string;
  locale: string;
  urlPath: string | null;
}

export type OAuthConsentRequest =
  | { errorRedirect: string }
  | {
      client: { name: string; redirectUri: string };
      sites: { id: string; slug: string; name: string }[];
      allSitesAllowed: boolean;
      activeSiteId: string;
    };

export interface OAuthGrantRow {
  id: number;
  clientName: string;
  userId: string;
  email: string;
  siteId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const BASE = "/api/v1";

let csrfToken: string | null = null;
export function setCsrf(token: string | null) {
  csrfToken = token;
}

export const ACTIVE_SITE_KEY = "paperboy.activeSite";

let activeSiteId: string | null = null;
export function setActiveSite(id: string | null) {
  activeSiteId = id;
}
export function getActiveSite(): string | null {
  return activeSiteId;
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: string[],
  ) {
    super(message);
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  siteOverride?: string,
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {};
  const isMutation = method !== "GET" && method !== "HEAD";
  if (body !== undefined) headers["content-type"] = "application/json";
  if (isMutation && csrfToken) headers["x-csrf-token"] = csrfToken;
  const site = siteOverride ?? activeSiteId;
  if (site) headers["x-paperboy-site"] = site;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: "include",
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (res.status === 401 && path !== "/auth/login" && path !== "/auth/me") {
    onUnauthorized?.();
  }
  // Why: Signing in again in another tab makes this tab's CSRF token stale, and every save then failed until a reload lost the edits.
  if (res.status === 403 && isMutation && !retried && (await isCsrfFailure(res.clone()))) {
    const me = await fetch(`${BASE}/auth/me`, { credentials: "include", signal });
    if (me.ok) {
      const session: unknown = await me.json();
      if (isRecord(session) && isString(session.csrfToken)) csrfToken = session.csrfToken;
      return request<T>(method, path, body, signal, siteOverride, true);
    }
  }
  return parseResponse<T>(res);
}

async function isCsrfFailure(res: Response): Promise<boolean> {
  try {
    const body: unknown = await res.json();
    return isRecord(body) && body.error === "csrf_failed";
  } catch {
    return false;
  }
}

function isResponseBody<T>(body: unknown): body is T {
  return body !== undefined;
}

function errorFrom(res: Response, body: unknown): ApiError {
  const problem = isRecord(body) ? body : {};
  const text = (key: string): string | undefined => {
    const value = problem[key];
    return isString(value) ? value : undefined;
  };
  const fallback =
    res.status === 413
      ? "File is too large (max 5 MB)."
      : res.statusText || `Request failed (${res.status})`;
  const fields: unknown[] | undefined = Array.isArray(problem.fields) ? problem.fields : undefined;
  return new ApiError(res.status, text("error") ?? "error", text("message") ?? text("error_description") ?? fallback, fields?.filter(isString));
}

async function parseResponse<T = unknown>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? parseJson(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) throw errorFrom(res, data);
  if (!isResponseBody<T>(data)) throw new ApiError(res.status, "unreadable_response", "The server sent an answer that could not be read.");
  return data;
}

export const api = {
  login: (email: string, password?: string) =>
    request<{ user: SessionUser; csrfToken: string } | { mfaRequired: true; mfaToken: string } | { passwordRequired: true }>(
      "POST",
      "/auth/login",
      password ? { email, password } : { email },
    ),
  loginMfa: (mfaToken: string, code: string) =>
    request<{ user: SessionUser; csrfToken: string }>("POST", "/auth/login/mfa", { mfaToken, code }),
  me: () => request<{ user: SessionUser; csrfToken: string }>("GET", "/auth/me"),
  logout: () => request<{ ok: boolean }>("POST", "/auth/logout"),

  mfaStatus: (signal?: AbortSignal) => request<{ enabled: boolean; backupCodesRemaining: number }>("GET", "/auth/2fa/status", undefined, signal),
  mfaSetup: () => request<{ secret: string; uri: string }>("POST", "/auth/2fa/setup"),
  mfaEnable: (code: string, password: string) => request<{ backupCodes: string[] }>("POST", "/auth/2fa/enable", { code, password }),
  mfaDisable: (password: string) => request<{ ok: boolean }>("POST", "/auth/2fa/disable", { password }),

  contentTypes: (signal?: AbortSignal) => request<ContentTypeDef[]>("GET", "/manage/content-types", undefined, signal),
  contentTypeUsage: (signal?: AbortSignal) =>
    request<Record<string, { items: number; inlineIn: number }>>("GET", "/manage/content-types-usage", undefined, signal),
  createContentType: (def: ContentTypeDef) => request<ContentTypeDef>("POST", "/manage/content-types", def),
  updateContentType: (name: string, def: ContentTypeDef) =>
    request<ContentTypeDef>("PUT", `/manage/content-types/${encodeURIComponent(name)}`, def),
  deleteContentType: (name: string) =>
    request<{ ok: boolean }>("DELETE", `/manage/content-types/${encodeURIComponent(name)}`),
  typeTemplates: (signal?: AbortSignal) => request<ContentTypeDef[]>("GET", "/manage/type-templates", undefined, signal),
  createTypeTemplate: (def: ContentTypeDef) => request<ContentTypeDef>("POST", "/manage/type-templates", def),
  updateTypeTemplate: (name: string, def: ContentTypeDef) =>
    request<ContentTypeDef>("PUT", `/manage/type-templates/${encodeURIComponent(name)}`, def),
  deleteTypeTemplate: (name: string) =>
    request<{ ok: boolean }>("DELETE", `/manage/type-templates/${encodeURIComponent(name)}`),
  instantiateTypeTemplate: (name: string, opts?: { updateExisting?: boolean; asName?: string; withBlocks?: boolean }) =>
    request<{
      type: ContentTypeDef;
      name: string;
      action: "created" | "updated";
      blocks?: { created: string[]; existing: string[]; missing: string[] };
    }>("POST", `/manage/type-templates/${encodeURIComponent(name)}/instantiate`, opts ?? {}),
  exportTypeTemplates: () =>
    request<{ format: string; version: number; exportedAt: string; templates: ContentTypeDef[] }>("GET", "/manage/type-templates/export"),
  importTypeTemplates: (body: { templates: unknown[]; overwrite?: boolean }) =>
    request<{ created: string[]; updated: string[]; skipped: { name: string; reason: string }[] }>(
      "POST",
      "/manage/type-templates/import",
      body,
    ),
  locales: (signal?: AbortSignal) => request<Locale[]>("GET", "/manage/locales", undefined, signal),
  localesAll: (signal?: AbortSignal) => request<Locale[]>("GET", "/manage/locales/all", undefined, signal),
  createLocale: (body: { code: string; displayName: string; fallbackLocaleCode?: string | null }) =>
    request<{ ok: boolean }>("POST", "/manage/locales", body),
  updateLocale: (code: string, body: { displayName?: string; fallbackLocaleCode?: string | null; enabled?: boolean; isDefault?: true }) =>
    request<{ ok: boolean }>("PATCH", `/manage/locales/${encodeURIComponent(code)}`, body),
  deleteLocale: (code: string) => request<{ ok: boolean }>("DELETE", `/manage/locales/${encodeURIComponent(code)}`),

  tree: (parentId?: string, signal?: AbortSignal) =>
    request<TreeNode[]>("GET", `/manage/content/tree${parentId ? `?parentId=${parentId}` : ""}`, undefined, signal),
  blocks: (signal?: AbortSignal) => request<BlockSummary[]>("GET", "/manage/blocks", undefined, signal),
  globals: (signal?: AbortSignal) => request<BlockSummary[]>("GET", "/manage/globals", undefined, signal),
  search: (q: string, signal?: AbortSignal) =>
    request<SearchResult[]>("GET", `/manage/content/search?q=${encodeURIComponent(q)}`, undefined, signal),
  pages: (signal?: AbortSignal, siteOverride?: string) =>
    request<PageSummary[]>("GET", "/manage/pages", undefined, signal, siteOverride),

  site: (signal?: AbortSignal) => request<{ startPageId: string | null; previewBaseUrl: string }>("GET", "/manage/site", undefined, signal),
  previewToken: (signal?: AbortSignal) => request<{ token: string; expiresAt: number; site?: string }>("GET", "/manage/preview-token", undefined, signal),
  setStartPage: (documentId: string | null, siteOverride?: string) =>
    request<{ ok: boolean }>("POST", "/manage/site/start-page", { documentId }, undefined, siteOverride),
  setPublicFiles: (body: Partial<Record<"canonicalBaseUrl" | EditableSeoFile, string | null>> & { localePrefix?: "always" | "except-default"; indexNow?: boolean }, siteOverride?: string) =>
    request<{ ok: boolean }>("POST", "/manage/site/public-files", body, undefined, siteOverride),
  setPreviewUrl: (url: string, siteOverride?: string) =>
    request<{ ok: boolean }>("POST", "/manage/site/preview-url", { url }, undefined, siteOverride),
  aiConfig: (signal?: AbortSignal) =>
    request<AiConfigStatus>("GET", "/manage/site/ai", undefined, signal),
  setAiConfig: (body: { provider?: AiProviderName; apiKey?: string | null; model?: string | null; baseUrl?: string | null; reasoningEffort?: AiReasoningEffortName | null }) =>
    request<AiConfigStatus>("POST", "/manage/site/ai", body),
  mailConfig: (signal?: AbortSignal) => request<MailStatus>("GET", "/manage/site/mail", undefined, signal),
  setMailConfig: (body: {
    provider?: MailProviderName | null;
    from?: string;
    smtpHost?: string;
    smtpPort?: number;
    smtpSecurity?: "tls" | "starttls";
    smtpUser?: string;
    secret?: string | null;
    allowedDomains?: string[];
  }) => request<MailStatus>("POST", "/manage/site/mail", body),
  mailTest: () => request<{ ok: boolean; to: string; source: "db" | "env" | "none"; message: string | null }>("POST", "/manage/site/mail/test", {}),
  aiTest: () =>
    request<{ ok: boolean; provider: AiProviderName; model: string; message: string | null }>("POST", "/manage/site/ai/test", {}),
  aiModels: () =>
    request<{ ok: boolean; provider: AiProviderName; models: string[]; message: string | null }>("GET", "/manage/site/ai/models"),

  stockConfig: (signal?: AbortSignal) =>
    request<StockConfigStatus>("GET", "/manage/stock/config", undefined, signal),
  setStockConfig: (body: { provider?: string; apiKey?: string | null }) =>
    request<StockConfigStatus>("POST", "/manage/stock/config", body),
  stockSearch: (q: string, signal?: AbortSignal) =>
    request<StockSearchResult[]>("GET", `/manage/stock/search?q=${encodeURIComponent(q)}`, undefined, signal),
  stockImport: (body: { providerId: string; alt?: string }) =>
    request<Asset>("POST", "/manage/stock/import", body),

  assets: (signal?: AbortSignal) => request<Asset[]>("GET", "/manage/assets", undefined, signal),
  updateAssetAlt: (documentId: string, alt: string) => request<Asset>("PUT", `/manage/assets/${documentId}`, { alt }),
  deleteAsset: (documentId: string) => request<{ ok: boolean }>("DELETE", `/manage/assets/${documentId}`),
  setAssetFolder: (documentId: string, folderId: string | null) =>
    request<{ ok: boolean }>("PUT", `/manage/assets/${documentId}/folder`, { folderId }),

  folders: (kind: FolderKind, signal?: AbortSignal) =>
    request<Folder[]>("GET", `/manage/folders?kind=${kind}`, undefined, signal),
  createFolder: (body: { kind: FolderKind; parentId?: string | null; name: string }) =>
    request<Folder>("POST", "/manage/folders", body),
  updateFolder: (documentId: string, body: { name?: string; parentId?: string | null }) =>
    request<Folder>("PUT", `/manage/folders/${documentId}`, body),
  deleteFolder: (documentId: string) => request<{ ok: boolean }>("DELETE", `/manage/folders/${documentId}`),
  setBlockFolder: (documentId: string, folderId: string | null) =>
    request<{ ok: boolean }>("PUT", `/manage/blocks/${documentId}/folder`, { folderId }),
  uploadAsset: async (file: File): Promise<Asset> => {
    const fd = new FormData();
    fd.append("file", file);
    const uploadHeaders: Record<string, string> = {};
    if (csrfToken) uploadHeaders["x-csrf-token"] = csrfToken; // Why: The browser must set the multipart content type itself, because only it knows the boundary.
    if (activeSiteId) uploadHeaders["x-paperboy-site"] = activeSiteId;
    const res = await fetch(`${BASE}/manage/assets`, {
      method: "POST",
      credentials: "include",
      headers: uploadHeaders,
      body: fd,
    });
    if (res.status === 401) onUnauthorized?.();
    return parseResponse<Asset>(res);
  },
  get: (documentId: string, locale: string, signal?: AbortSignal) =>
    request<ContentDetail>("GET", `/manage/content/${documentId}?locale=${locale}`, undefined, signal),
  versions: (documentId: string, locale: string, signal?: AbortSignal) =>
    request<
      Array<{ id: number; versionNumber: number; status: string; isCurrentPublished: boolean; name: string; createdAt: string; createdBy: string | null; createdVia: "mcp" | "agent" | "web" | null; needsReview: boolean; publishAt: string | null; expireAt: string | null }>
    >("GET", `/manage/content/${documentId}/versions?locale=${locale}`, undefined, signal),
  references: (documentId: string, signal?: AbortSignal) =>
    request<Array<{ documentId: string; name: string; type: string; kind: string; fields: string[] }>>(
      "GET",
      `/manage/content/${documentId}/references`,
      undefined,
      signal,
    ),
  approveReview: (documentId: string, locale: string) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/review?locale=${locale}`),
  agentReview: (signal?: AbortSignal) => request<{ required: boolean }>("GET", "/manage/site/agent-review", undefined, signal),
  setAgentReview: (required: boolean) => request<{ required: boolean }>("POST", "/manage/site/agent-review", { required }),
  version: (documentId: string, locale: string, versionId: number, signal?: AbortSignal) =>
    request<VersionDetail>("GET", `/manage/content/${documentId}/versions/${versionId}?locale=${locale}`, undefined, signal),
  create: (body: { type: string; parentId: string | null; locale: string; name: string }) =>
    request<ContentDetail>("POST", "/manage/content", body),
  update: (
    documentId: string,
    locale: string,
    body: {
      name?: string;
      slug?: string | null;
      displayInNav?: boolean;
      data: Record<string, unknown>;
      revision?: number;
    },
  ) => request<ContentDetail>("PUT", `/manage/content/${documentId}?locale=${locale}`, body),
  publish: (documentId: string, locale: string) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/publish?locale=${locale}`),
  schedule: (documentId: string, locale: string, body: { publishAt: string | null; expireAt: string | null }) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/schedule?locale=${locale}`, body),
  unpublish: (documentId: string, locale: string) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/unpublish?locale=${locale}`),
  discardDraft: (documentId: string, locale: string) =>
    request<{ ok: boolean }>("POST", `/manage/content/${documentId}/discard-draft?locale=${locale}`),
  deleteVariant: (documentId: string, locale: string) =>
    request<{ ok: boolean; deleted: number }>("DELETE", `/manage/content/${documentId}/variant?locale=${encodeURIComponent(locale)}`),
  move: (documentId: string, body: { parentId?: string | null; beforeId?: string | null; afterId?: string | null }) =>
    request<{ ok: boolean }>("POST", `/manage/content/${documentId}/move`, body),
  setChildSort: (documentId: string, childSort: string) =>
    request<{ ok: boolean }>("POST", `/manage/content/${documentId}/child-sort`, { childSort }),
  duplicate: (documentId: string, locale: string) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/duplicate?locale=${locale}`),
  trash: (documentId: string) =>
    request<{ ok: boolean; trashed: number }>("DELETE", `/manage/content/${documentId}`),
  restoreContent: (documentId: string) =>
    request<{ ok: boolean; restored: number }>("POST", `/manage/content/${documentId}/restore`),
  listTrash: (signal?: AbortSignal) => request<TrashRow[]>("GET", "/manage/content/trash", undefined, signal),
  emptyTrash: () => request<{ ok: boolean; purged: number }>("POST", "/manage/content/trash/empty"),
  restoreVersion: (documentId: string, locale: string, versionId: number) =>
    request<ContentDetail>("POST", `/manage/content/${documentId}/versions/${versionId}/restore?locale=${locale}`),

  changePassword: (oldPassword: string, newPassword: string) =>
    request<{ ok: boolean }>("POST", "/auth/change-password", { oldPassword, newPassword }),

  users: (signal?: AbortSignal) => request<ManagedUser[]>("GET", "/manage/users", undefined, signal),
  createUser: (body: { email: string; name: string; password?: string; roles: RoleName[]; siteRoles?: ManagedUser["siteRoles"]; sections?: string[] }) =>
    request<{ id: string }>("POST", "/manage/users", body),
  updateUser: (id: string, body: { name?: string; email?: string; roles?: RoleName[]; siteRoles?: ManagedUser["siteRoles"]; sections?: string[] }) =>
    request<{ ok: boolean }>("PUT", `/manage/users/${id}`, body),
  deleteUser: (id: string) => request<{ ok: boolean }>("DELETE", `/manage/users/${id}`),
  unlockUser: (id: string) => request<{ ok: boolean }>("POST", `/manage/users/${id}/unlock`),

  deliveryKeys: (signal?: AbortSignal) => request<DeliveryKeyRow[]>("GET", "/manage/delivery-keys", undefined, signal),
  createDeliveryKey: (name: string, type: "public" | "preview") =>
    request<{ key: string }>("POST", "/manage/delivery-keys", { name, type }),
  renameDeliveryKey: (id: number, name: string) => request<{ ok: boolean }>("PUT", `/manage/delivery-keys/${id}`, { name }),
  revokeDeliveryKey: (id: number) => request<{ ok: boolean }>("POST", `/manage/delivery-keys/${id}/revoke`),

  mcpTokens: (signal?: AbortSignal) =>
    request<McpTokenRow[]>("GET", "/manage/mcp-tokens", undefined, signal),
  createMcpToken: (name: string, allSites = false) =>
    request<{ token: string }>("POST", "/manage/mcp-tokens", { name, allSites }),
  revokeMcpToken: (id: number) => request<{ ok: boolean }>("POST", `/manage/mcp-tokens/${id}/revoke`),

  oauthRequest: (query: string, signal?: AbortSignal) =>
    request<OAuthConsentRequest>("GET", `/oauth/authorize/request?${query}`, undefined, signal),
  oauthDecide: (params: Record<string, string>, approve: boolean, siteId: string | null) =>
    request<{ redirectTo: string }>("POST", "/oauth/authorize", { ...params, approve, siteId }),
  oauthGrants: (signal?: AbortSignal) => request<OAuthGrantRow[]>("GET", "/manage/oauth-grants", undefined, signal),
  revokeOAuthGrant: (id: number) => request<{ ok: boolean }>("POST", `/manage/oauth-grants/${id}/revoke`),

  webhooks: (signal?: AbortSignal) => request<WebhookRow[]>("GET", "/manage/webhooks", undefined, signal),
  createWebhook: (body: { name: string; url: string; events?: string[] }) =>
    request<{ id: number; secret: string }>("POST", "/manage/webhooks", body),
  deleteWebhook: (id: number) => request<{ ok: boolean }>("DELETE", `/manage/webhooks/${id}`),

  forms: (signal?: AbortSignal) => request<FormRow[]>("GET", "/manage/forms", undefined, signal),
  submissions: (opts: { formId?: string; limit?: number; offset?: number } = {}, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<{ items: SubmissionRow[]; total: number }>("GET", `/manage/forms/submissions?${qs}`, undefined, signal);
  },
  submission: (submissionId: string, signal?: AbortSignal) =>
    request<SubmissionRow>("GET", `/manage/forms/submissions/${encodeURIComponent(submissionId)}`, undefined, signal),
  redirects: (signal?: AbortSignal) => request<RedirectRule[]>("GET", "/manage/redirects", undefined, signal),
  createRedirect: (body: RedirectInput) => request<RedirectWriteResult>("POST", "/manage/redirects", body),
  updateRedirect: (id: number, body: Partial<RedirectInput>) => request<RedirectWriteResult>("PATCH", `/manage/redirects/${id}`, body),
  deleteRedirects: (ids: number[]) => request<{ deleted: number }>("POST", "/manage/redirects/delete", { ids }),
  testRedirect: (url: string, signal?: AbortSignal) => request<RedirectTestResult>("GET", `/manage/redirects/test?url=${encodeURIComponent(url)}`, undefined, signal),
  notFound: (signal?: AbortSignal) => request<NotFoundRow[]>("GET", "/manage/redirects/not-found", undefined, signal),
  dismissNotFound: (paths: string[]) => request<{ deleted: number }>("POST", "/manage/redirects/not-found/delete", { paths }),
  importRedirects: (csv: string, dryRun: boolean) => request<RedirectImportResult>("POST", "/manage/redirects/import", { csv, dryRun }),
  redirectsCsv: async (): Promise<string> => {
    const headers: Record<string, string> = {};
    if (activeSiteId) headers["x-paperboy-site"] = activeSiteId;
    const res = await fetch(`${BASE}/manage/redirects.csv`, { method: "GET", credentials: "include", headers });
    if (res.status === 401) onUnauthorized?.();
    if (!res.ok) return parseResponse<string>(res);
    return res.text();
  },
  submissionsCsv: async (formId?: string): Promise<string> => {
    const headers: Record<string, string> = {};
    if (activeSiteId) headers["x-paperboy-site"] = activeSiteId;
    const res = await fetch(`${BASE}/manage/forms/submissions.csv${formId ? `?formId=${encodeURIComponent(formId)}` : ""}`, {
      method: "GET",
      credentials: "include",
      headers,
    });
    if (res.status === 401) onUnauthorized?.();
    if (!res.ok) return parseResponse<string>(res);
    return res.text();
  },
  deleteSubmission: (submissionId: string) =>
    request<{ ok: boolean }>("DELETE", `/manage/forms/submissions/${encodeURIComponent(submissionId)}`),
  eraseSubmissions: (email: string) => request<{ deleted: number }>("POST", "/manage/forms/submissions/erase", { email }),

  audit: (
    opts: { limit?: number; before?: number; action?: string; documentId?: string; from?: string; to?: string } = {},
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<AuditRow[]>("GET", `/manage/audit?${qs}`, undefined, signal);
  },

  aiStatus: (signal?: AbortSignal) => request<{ enabled: boolean; tasks: string[] }>("GET", "/ai/status", undefined, signal),
  aiAssist: (task: AiTask, input: string, opts?: { targetLocale?: string; instruction?: string; context?: string }) =>
    request<AiResult>("POST", "/ai/assist", { task, input, ...opts }),
  aiAltText: (documentId: string) =>
    request<AiResult>("POST", "/ai/alt-text", { documentId }),
  aiTranslate: (texts: string[], targetLocale: string) =>
    request<{ results: string[]; provider: AiResult["provider"] }>("POST", "/ai/translate", { texts, targetLocale }),

  aiAgent: async (
    body: { brief: string; parentId: string | null; locale: string },
    onEvent: (ev: AgentEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (csrfToken) headers["x-csrf-token"] = csrfToken;
    if (activeSiteId) headers["x-paperboy-site"] = activeSiteId;
    const res = await fetch(`${BASE}/ai/agent`, {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) {
      if (res.status === 401) onUnauthorized?.();
      await parseResponse(res);
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = chunk.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        try {
          const event = parseJson(line.slice(6));
          if (isAgentEvent(event)) onEvent(event);
        } catch {
          // Why: One malformed event must not end the stream, since the run goes on and later events still matter.
        }
      }
    }
  },

  sites: () => request<{ sites: SiteRow[]; activeSiteId: string }>("GET", "/manage/sites"),
  createSite: (body: { slug: string; name: string; defaultLocale: string }) => request<SiteRow>("POST", "/manage/sites", body),
  renameSite: (id: string, body: { name?: string; slug?: string }) => request<SiteRow>("PATCH", `/manage/sites/${id}`, body),
  deleteSite: (id: string, confirmSlug: string) =>
    request<{ ok: boolean; contentItems: number; assets: number; deliveryKeys: number }>("DELETE", `/manage/sites/${id}?confirm=${encodeURIComponent(confirmSlug)}`),

  experiments: (opts: { status?: ExperimentStatus; documentId?: string } = {}, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v) qs.set(k, v);
    return request<ExperimentView[]>("GET", `/manage/experiments?${qs}`, undefined, signal);
  },
  experiment: (id: number, signal?: AbortSignal) => request<ExperimentDetail>("GET", `/manage/experiments/${id}`, undefined, signal),
  createExperiment: (body: ExperimentInput & { documentId: string; locale: string; area: string }) => request<ExperimentView>("POST", "/manage/experiments", body),
  updateExperiment: (id: number, body: Partial<ExperimentInput>) => request<ExperimentView>("PATCH", `/manage/experiments/${id}`, body),
  startExperiment: (id: number) => request<ExperimentView>("POST", `/manage/experiments/${id}/start`),
  pauseExperiment: (id: number) => request<ExperimentView>("POST", `/manage/experiments/${id}/pause`),
  endExperiment: (id: number, body: { winner?: string | null; apply?: WinnerApply }) =>
    request<{ experiment: ExperimentView; applied: WinnerApply }>("POST", `/manage/experiments/${id}/end`, body),
  experimentSettings: (signal?: AbortSignal) => request<ExperimentSettings>("GET", "/manage/experiments/settings", undefined, signal),
  setExperimentSettings: (body: { mode?: ExperimentMode; warnDays?: number }) => request<ExperimentSettings>("PUT", "/manage/experiments/settings", body),

  dashboard: (signal?: AbortSignal) => request<DashboardData>("GET", "/manage/dashboard", undefined, signal),
};

export interface ExperimentView {
  id: number;
  documentId: string;
  locale: string;
  area: string;
  pageName: string | null;
  name: string;
  hypothesis: string | null;
  status: ExperimentStatus;
  goal: string;
  baselineRate: number | null;
  mde: number | null;
  endsAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  winner: string | null;
  needsReview: boolean;
  createdVia: string | null;
  createdAt: string;
  updatedAt: string;
  arms: { key: string; label: string | null; weight: number; blocks: BlockInstance[] | null }[];
  results: ArmResult[];
  verdict: ExperimentVerdict;
  estimate: { perDay: number | null; daysLeft: number | null };
}
export interface ExperimentDetail extends ExperimentView {
  daily: { day: string; arm: string; exposures: number; conversions: number }[];
}
export interface ExperimentInput {
  name: string;
  hypothesis?: string | null;
  goal?: string;
  baselineRate?: number | null;
  mde?: number | null;
  endsAt?: string | null;
  arms: { key?: string; label?: string | null; weight?: number; blocks?: BlockInstance[] }[];
}
export type WinnerApply = "draft" | "publish" | "none";
export interface ExperimentSettings {
  mode: ExperimentMode;
  warnDays: number;
  overdue: number[];
}

export type DashboardData = DashboardOut;
export type { SeoFilesConfig };
export type EditableSeoFile = Exclude<keyof SeoFilesConfig, "indexNowKey">;
export type SiteRow = SiteOut;
export type { RedirectStatus };
export type RedirectTarget = RedirectTargetOut;
export type RedirectRule = RedirectOut;
export interface RedirectInput {
  source: string;
  target?: string | null;
  targetDocumentId?: string | null;
  targetLocale?: string | null;
  status?: RedirectStatus;
  keepQuery?: boolean;
  note?: string | null;
}
export interface RedirectWriteResult {
  redirect: RedirectRule;
  collapsed: boolean;
  repointed: number;
}
export interface RedirectTestResult {
  hops: number;
  steps: { path: string; result: "page" | "redirect" | "gone" | "external" | "not-found" | "loop"; ruleId?: number; status?: RedirectStatus; location?: string | null; page?: { documentId: string; locale: string } }[];
}
export interface NotFoundRow {
  path: string;
  hits: number;
  firstSeen: string;
  lastSeen: string;
  coveredBy: number | null;
}
export interface RedirectImportResult {
  created: number;
  updated: number;
  errors: number;
  rows: { line: number; source: string; target: string; action: "create" | "update" | "unchanged" | "error"; message?: string }[];
}

const AGENT_EVENT_TYPES = ["status", "tool", "tool_done", "done", "error"] as const;

function isAgentEvent(value: unknown): value is AgentEvent {
  return isRecord(value) && isOneOf(AGENT_EVENT_TYPES, value.type);
}

export interface AgentEvent {
  type: (typeof AGENT_EVENT_TYPES)[number];
  text?: string;
  name?: string;
  ok?: boolean;
  created?: Array<{ documentId: string; name: string; type: string }>;
  touched?: Array<{ documentId: string; name: string; locale: string }>;
}

export type { AiTask };
