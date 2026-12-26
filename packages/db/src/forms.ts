import {
  type FormSpec,
  type SharedBlockResolver,
  coerceSubmissionValues,
  fieldSnapshot,
  formSpecFrom,
  isFormFieldType,
  isFormType,
  mailAddress,
  submissionErrors,
  submissionSchemaFor,
} from "@paperboy/shared";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "./client.js";
import { isRecord } from "./narrow.js";
import { Errors } from "./errors.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { resolveDefaultLocale } from "./content.js";
import { publishWindowOpen } from "./delivery.js";
import { queueFormMail } from "./mail.js";
import { contentItem, contentVersion, formSubmission, locale as localeTable, siteSetting } from "./schema.js";

// Why: The public submit path never reads a session or an access context, so an anonymous post has no authority to misuse.

export const DEFAULT_RETENTION_SETTING_KEY = "submissionRetentionDays";

export interface FormSettings {
  retentionDays: number | null;
  captureMetadata: boolean;
  notifyWebhooks: boolean;
  notifyEmail: string;
  notifyByEmail: boolean;
}

export interface PublishedForm {
  formId: string;
  siteId: string;
  locale: string;
  cv: number;
  name: string;
  spec: FormSpec;
  settings: FormSettings;
}

const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asStr = (v: unknown): string => (typeof v === "string" ? v : "");

// Why: A CORS preflight carries no key, so the site and its allowed origins can only be found from the form's id.
export async function formSiteId(db: Database, formId: string): Promise<string | null> {
  const rows = await db
    .select({ siteId: contentItem.siteId, type: contentItem.type, deletedAt: contentItem.deletedAt })
    .from(contentItem)
    .where(eq(contentItem.documentId, formId))
    .limit(1);
  const item = rows[0];
  return item && !item.deletedAt && isFormType(item.type) ? item.siteId : null;
}

export async function loadPublishedForm(
  db: Database,
  siteId: string,
  formId: string,
  locale: string,
): Promise<PublishedForm | null> {
  const items = await db
    .select()
    .from(contentItem)
    .where(and(eq(contentItem.documentId, formId), eq(contentItem.siteId, siteId)))
    .limit(1);
  const item = items[0];
  if (!item || item.deletedAt || !isFormType(item.type)) return null;

  const now = new Date();
  const rows = (
    await db
      .select()
      .from(contentVersion)
      .where(
        and(
          eq(contentVersion.documentId, formId),
          eq(contentVersion.status, "published"),
          eq(contentVersion.isCurrentPublished, true),
        ),
      )
  ).filter((r) => publishWindowOpen(r, now));
  const [firstVariant] = rows;
  if (!firstVariant) return null;

  const enabled = await db.select({ code: localeTable.code }).from(localeTable).where(eq(localeTable.enabled, true));
  const known = rows.some((r) => r.locale === locale) && enabled.some((l) => l.code === locale);
  if (!known) locale = await resolveDefaultLocale(db, siteId);

  const row = rows.find((r) => r.locale === locale) ?? firstVariant;
  const data = row.data ?? {};
  const variants = rows.map((r) => r.data ?? {});
  const ordered = [data, ...variants.filter((v) => v !== data)];

  // Why: Settings are stored per locale and the strictest wins: reading one row let a caller pick a locale without the challenge.
  const firstDefined = <T>(read: (v: Record<string, unknown>) => T | null | undefined): T | null => {
    for (const v of ordered) {
      const got = read(v);
      if (got !== null && got !== undefined) return got;
    }
    return null;
  };

  const retentionDays = variants
    .map((v) => asNum(v.retentionDays))
    .filter((n): n is number => n !== null)
    .reduce<number | null>((min, n) => (min === null || n < min ? n : min), null);
  const requiresTurnstile = variants.some((v) => asStr(v.spamProtection) === "heuristics+turnstile");

  const spec = formSpecFrom(data, { sharedBlock: await publishedFieldBlocks(db, siteId, data.fields, row.locale, now) });
  return {
    formId,
    siteId,
    locale: row.locale,
    cv: row.cv,
    name: row.name,
    spec: { ...spec, turnstile: spec.turnstile || requiresTurnstile },
    settings: {
      retentionDays,
      captureMetadata: firstDefined((v) => (typeof v.captureMetadata === "boolean" ? v.captureMetadata : null)) === true,
      notifyWebhooks: firstDefined((v) => (typeof v.notifyWebhooks === "boolean" ? v.notifyWebhooks : null)) === true,
      notifyEmail: firstDefined((v) => (typeof v.notifyEmail === "string" && v.notifyEmail ? v.notifyEmail : null)) ?? "",
      notifyByEmail: firstDefined((v) => (typeof v.notifyByEmail === "boolean" ? v.notifyByEmail : null)) === true,
    },
  };
}

async function publishedFieldBlocks(
  db: Database,
  siteId: string,
  area: unknown,
  locale: string,
  now: Date,
): Promise<SharedBlockResolver> {
  const refs = [
    ...new Set(
      (Array.isArray(area) ? area : [])
        .map((b) => (isRecord(b) ? b.ref : undefined))
        .filter((r): r is string => typeof r === "string" && r !== ""),
    ),
  ];
  const blocks = new Map<string, { blockType: string; data: Record<string, unknown> }>();
  if (refs.length === 0) return (documentId) => blocks.get(documentId);

  const items = (
    await db
      .select({ documentId: contentItem.documentId, type: contentItem.type })
      .from(contentItem)
      .where(and(inArray(contentItem.documentId, refs), eq(contentItem.siteId, siteId), isNull(contentItem.deletedAt)))
  ).filter((i) => isFormFieldType(i.type));
  if (items.length === 0) return (documentId) => blocks.get(documentId);

  const rows = (
    await db
      .select()
      .from(contentVersion)
      .where(
        and(
          inArray(contentVersion.documentId, items.map((i) => i.documentId)),
          eq(contentVersion.status, "published"),
          eq(contentVersion.isCurrentPublished, true),
        ),
      )
  ).filter((r) => publishWindowOpen(r, now));
  for (const item of items) {
    const variants = rows.filter((r) => r.documentId === item.documentId);
    const own = variants.find((r) => r.locale === locale) ?? variants[0];
    if (!own) continue;
    const data: Record<string, unknown> = {};
    for (const v of variants) if (v !== own) Object.assign(data, v.data);
    Object.assign(data, own.data);
    blocks.set(item.documentId, { blockType: item.type, data });
  }
  return (documentId) => blocks.get(documentId);
}

async function instanceRetentionDays(db: Database): Promise<number | null> {
  const rows = await db
    .select()
    .from(siteSetting)
    .where(eq(siteSetting.key, DEFAULT_RETENTION_SETTING_KEY))
    .limit(1);
  const v = rows[0]?.value;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (isRecord(v)) {
    const d = v.days;
    if (typeof d === "number" && Number.isFinite(d) && d > 0) return d;
  }
  return null;
}

export interface SubmitInput {
  siteId: string;
  formId: string;
  locale: string;
  values: Record<string, unknown>;
  meta?: { ip?: string; userAgent?: string; referer?: string };
  idempotencyKey?: string;
  defaultRetentionDays?: number;
  mail?: () => Promise<{ maxPerFormPerHour: number } | null>;
}

export type SubmitResult =
  | { ok: true; submissionId: string; form: PublishedForm; replayed: boolean; values: Record<string, unknown>; mailQueued?: boolean }
  | { ok: false; fields: Record<string, string> };

export async function submitForm(db: Database, input: SubmitInput): Promise<SubmitResult> {
  const form = await loadPublishedForm(db, input.siteId, input.formId, input.locale);
  if (!form) throw Errors.notFound("Form not found, not published, or not available for this site.");

  const coerced = coerceSubmissionValues(form.spec, input.values);
  const parsed = submissionSchemaFor(form.spec).safeParse(coerced);
  if (!parsed.success) return { ok: false, fields: submissionErrors(parsed.error) };

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(formSubmission)
      .where(and(eq(formSubmission.formId, input.formId), eq(formSubmission.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (existing[0]) return { ok: true, submissionId: existing[0].submissionId, form, replayed: true, values: existing[0].values ?? {} };
  }

  const retentionDays =
    form.settings.retentionDays ?? (await instanceRetentionDays(db)) ?? input.defaultRetentionDays ?? null;
  const expiresAt = retentionDays ? new Date(Date.now() + retentionDays * 86_400_000) : null;
  const submissionId = `sub_${nanoid(18)}`;
  const meta = form.settings.captureMetadata ? (input.meta ?? {}) : {};

  const wantsMail = form.settings.notifyByEmail && form.settings.notifyEmail.trim() !== "";
  const mail = wantsMail && input.mail ? await input.mail() : null;
  const mailQueued = !!mail;
  try {
    // Why: Queued in the same transaction, so a crash after the commit still leaves the notification to send.
    await db.transaction(async (tx) => {
      await tx.insert(formSubmission).values({
        submissionId,
        siteId: input.siteId,
        formId: input.formId,
        formCv: form.cv,
        locale: form.locale,
        values: parsed.data,
        fieldSnapshot: fieldSnapshot(form.spec),
        meta,
        idempotencyKey: input.idempotencyKey ?? null,
        expiresAt,
      });
      if (mailQueued) {
        await queueFormMail(
          tx,
          { submissionId, siteId: input.siteId, formId: input.formId, formName: form.name, recipients: form.settings.notifyEmail },
          mail.maxPerFormPerHour,
        );
      }
    });
  } catch (err) {
    if (input.idempotencyKey) {
      const raced = await db
        .select()
        .from(formSubmission)
        .where(and(eq(formSubmission.formId, input.formId), eq(formSubmission.idempotencyKey, input.idempotencyKey)))
        .limit(1);
      if (raced[0]) return { ok: true, submissionId: raced[0].submissionId, form, replayed: true, values: raced[0].values ?? {} };
    }
    throw err;
  }
  return { ok: true, submissionId, form, replayed: false, values: parsed.data, mailQueued };
}

export interface SubmissionRow {
  submissionId: string;
  formId: string;
  formName?: string;
  locale: string;
  values: Record<string, unknown>;
  fieldSnapshot: { name: string; label: string; kind: string }[];
  meta: Record<string, unknown>;
  createdAt: string;
  expiresAt: string | null;
}

const toRow = (r: typeof formSubmission.$inferSelect): SubmissionRow => ({
  submissionId: r.submissionId,
  formId: r.formId,
  locale: r.locale,
  values: r.values ?? {},
  fieldSnapshot: r.fieldSnapshot ?? [],
  meta: r.meta ?? {},
  createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
});

export interface FormNotifyStatus {
  published: boolean;
  email: "on" | "off" | "no-recipients" | "no-provider";
  recipients: string;
  webhooks: boolean;
  lastEmail: { status: string; at: string; error: string | null; nextAttemptAt: string | null } | null;
}

export interface FormListRow {
  formId: string;
  name: string;
  submissions: number;
  lastAt: string | null;
  notify: FormNotifyStatus;
}

function emailStatus(switchedOn: boolean, recipients: string, mailConfigured: boolean | undefined): FormNotifyStatus["email"] {
  if (!switchedOn) return "off";
  if (!recipients) return "no-recipients";
  return mailConfigured === false ? "no-provider" : "on";
}

export async function listForms(db: Database, ctx: AccessContext, opts: { mailConfigured?: boolean } = {}): Promise<FormListRow[]> {
  requirePermission(ctx, "submission.read");
  const items = await db
    .select({ documentId: contentItem.documentId, type: contentItem.type })
    .from(contentItem)
    .where(and(eq(contentItem.siteId, ctx.siteId), eq(contentItem.type, "Form")));
  const live = items.filter((i) => isFormType(i.type)).map((i) => i.documentId);
  if (live.length === 0) return [];

  const names = await db
    .select({ documentId: contentVersion.documentId, name: contentVersion.name })
    .from(contentVersion)
    .where(inArray(contentVersion.documentId, live));
  const counts = await db
    .select({
      formId: formSubmission.formId,
      n: count(formSubmission.id),
      lastAt: sql<Date | null>`max(${formSubmission.createdAt})`,
    })
    .from(formSubmission)
    .where(and(eq(formSubmission.siteId, ctx.siteId), inArray(formSubmission.formId, live)))
    .groupBy(formSubmission.formId);
  const lastMail = await db.execute<{ formId: string; status: string; at: string; error: string | null; nextAttemptAt: string | null }>(sql`
    SELECT DISTINCT ON (form_id) form_id AS "formId", status, coalesce(sent_at, created_at) AS at, last_error AS error,
           CASE WHEN status = 'pending' THEN next_attempt_at END AS "nextAttemptAt"
    FROM mail_delivery
    WHERE site_id = ${ctx.siteId} AND form_id IN (${sql.join(live.map((id) => sql`${id}`), sql`, `)}) AND status <> 'suppressed'
    ORDER BY form_id, created_at DESC
  `);
  const published = new Map(await Promise.all(live.map(async (id) => [id, await loadPublishedForm(db, ctx.siteId, id, "")] as const)));

  return live.map((formId) => {
    const c = counts.find((x) => x.formId === formId);
    const settings = published.get(formId)?.settings;
    const recipients = settings?.notifyEmail.trim() ?? "";
    const m = lastMail.find((x) => x.formId === formId);
    return {
      formId,
      name: names.find((n) => n.documentId === formId)?.name ?? formId,
      submissions: Number(c?.n ?? 0),
      lastAt: c?.lastAt ? new Date(c.lastAt).toISOString() : null,
      notify: {
        published: !!settings,
        email: emailStatus(settings?.notifyByEmail ?? false, recipients, opts.mailConfigured),
        recipients,
        webhooks: settings?.notifyWebhooks ?? false,
        lastEmail: m
          ? { status: m.status, at: new Date(m.at).toISOString(), error: m.error, nextAttemptAt: m.nextAttemptAt ? new Date(m.nextAttemptAt).toISOString() : null }
          : null,
      },
    };
  });
}

export async function listSubmissions(
  db: Database,
  ctx: AccessContext,
  opts: { formId?: string; limit?: number; offset?: number } = {},
): Promise<{ items: SubmissionRow[]; total: number }> {
  requirePermission(ctx, "submission.read");
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where = opts.formId
    ? and(eq(formSubmission.siteId, ctx.siteId), eq(formSubmission.formId, opts.formId))
    : eq(formSubmission.siteId, ctx.siteId);

  const rows = await db
    .select()
    .from(formSubmission)
    .where(where)
    .orderBy(desc(formSubmission.createdAt))
    .limit(limit)
    .offset(offset);
  const totals = await db.select({ n: count(formSubmission.id) }).from(formSubmission).where(where);
  return { items: rows.map(toRow), total: Number(totals[0]?.n ?? 0) };
}

export async function getSubmission(
  db: Database,
  ctx: AccessContext,
  submissionId: string,
): Promise<SubmissionRow | null> {
  requirePermission(ctx, "submission.read");
  const rows = await db
    .select()
    .from(formSubmission)
    .where(and(eq(formSubmission.submissionId, submissionId), eq(formSubmission.siteId, ctx.siteId)))
    .limit(1);
  return rows[0] ? toRow(rows[0]) : null;
}

export async function deleteSubmission(db: Database, ctx: AccessContext, submissionId: string): Promise<boolean> {
  requirePermission(ctx, "submission.manage");
  const res = await db
    .delete(formSubmission)
    .where(and(eq(formSubmission.submissionId, submissionId), eq(formSubmission.siteId, ctx.siteId)))
    .returning({ id: formSubmission.id });
  return res.length > 0;
}

export async function eraseSubmissionsByEmail(
  db: Database,
  ctx: AccessContext,
  email: string,
): Promise<{ deleted: number }> {
  requirePermission(ctx, "submission.manage");
  const address = mailAddress(email.trim());
  if (!address) {
    throw Errors.validation(`"${email.trim().slice(0, 80)}" is not one email address. Erase by the full address the person gave, e.g. kari@example.com.`, ["email"]);
  }
  // Why: The whole address must match: a plain substring search for ann@x.no also erased the answers of joann@x.no.
  const escaped = address.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  const pattern = `(?<![a-z0-9._%+-])${escaped}(?![a-z0-9_%+-]|\\.[a-z0-9])`;
  const res = await db
    .delete(formSubmission)
    .where(
      and(
        eq(formSubmission.siteId, ctx.siteId),
        sql`exists (
          select 1 from jsonb_each_text(${formSubmission.values}) kv
          where kv.value ~* ${pattern}
        )`,
      ),
    )
    .returning({ id: formSubmission.id });
  return { deleted: res.length };
}

function csvText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return v.toString();
  return JSON.stringify(v);
}

export function submissionsToCsv(rows: SubmissionRow[]): string {
  const columns: { name: string; label: string }[] = [];
  for (const r of rows) {
    for (const f of r.fieldSnapshot) {
      if (!columns.some((c) => c.name === f.name)) columns.push({ name: f.name, label: f.label || f.name });
    }
    for (const k of Object.keys(r.values)) {
      if (!columns.some((c) => c.name === k)) columns.push({ name: k, label: k });
    }
  }
  const esc = (v: unknown): string => {
    const s = csvText(v);
    // Why: A spreadsheet runs a cell that starts with =, +, - or @ as a formula.
    const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${guarded.replace(/"/g, '""')}"`;
  };
  const header = ["Submitted at", "Submission ID", "Locale", ...columns.map((c) => c.label)];
  const lines = [header.map(esc).join(",")];
  for (const r of rows) {
    lines.push(
      [r.createdAt, r.submissionId, r.locale, ...columns.map((c) => r.values[c.name])].map(esc).join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export async function exportSubmissions(
  db: Database,
  ctx: AccessContext,
  formId?: string,
): Promise<{ csv: string; rows: number }> {
  requirePermission(ctx, "submission.read");
  const where = formId
    ? and(eq(formSubmission.siteId, ctx.siteId), eq(formSubmission.formId, formId))
    : eq(formSubmission.siteId, ctx.siteId);
  const rows = await db.select().from(formSubmission).where(where).orderBy(asc(formSubmission.createdAt));
  const mapped = rows.map(toRow);
  return { csv: submissionsToCsv(mapped), rows: mapped.length };
}

export async function runSubmissionRetention(db: Database, now: Date = new Date()): Promise<{ deleted: number }> {
  const res = await db
    .delete(formSubmission)
    .where(and(isNotNull(formSubmission.expiresAt), lte(formSubmission.expiresAt, now)))
    .returning({ id: formSubmission.id });
  return { deleted: res.length };
}
