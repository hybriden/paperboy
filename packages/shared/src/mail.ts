import { scalarToString } from "./values.js";

export const MAIL_PROVIDERS = ["smtp", "resend"] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];
export const SMTP_SECURITIES = ["tls", "starttls"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITIES)[number];

export interface MailAddress {
  name?: string;
  address: string;
}

export interface MailMessage {
  from: MailAddress;
  replyTo?: MailAddress;
  to: MailAddress[];
  subject: string;
  text: string;
  html: string;
}

// Why: A line break in any header value, display names included, could start a header such as Bcc.
export function headerSafe(value: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this strips
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

const ADDRESS_RE = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[^\s@<>()[\]",;:\\]{2,}$/;

export function mailAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const a = headerSafe(value);
  return a.length <= 254 && ADDRESS_RE.test(a) ? a : null;
}

export function parseRecipients(list: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const part of list.split(/[,;\n]/)) {
    const raw = part.trim();
    if (!raw) continue;
    const a = mailAddress(raw);
    if (!a) invalid.push(headerSafe(raw).slice(0, 100));
    else if (!seen.has(a.toLowerCase())) {
      seen.add(a.toLowerCase());
      valid.push(a);
    }
  }
  return { valid, invalid };
}

export function parseMailbox(value: string): MailAddress | null {
  // Why: The obvious regex backtracks on long runs of spaces.
  const v = value.trim();
  const lt = v.lastIndexOf("<");
  if (lt === -1) {
    const address = mailAddress(v);
    return address ? { address } : null;
  }
  if (!v.endsWith(">") || v.indexOf(">") !== v.length - 1) return null;
  const address = mailAddress(v.slice(lt + 1, -1));
  if (!address) return null;
  const name = headerSafe(v.slice(0, lt)).replace(/["\\]/g, "");
  return name ? { name, address } : { address };
}

export function formatMailbox(a: MailAddress): string {
  const address = headerSafe(a.address);
  const name = a.name ? headerSafe(a.name).replace(/["\\]/g, "") : "";
  return name ? `"${name}" <${address}>` : address;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function answerText(v: unknown): string {
  if (Array.isArray(v)) return v.map(answerText).filter(Boolean).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return scalarToString(v);
}

const when = (at: Date): string => `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;

export interface SubmissionMailInput {
  formName: string;
  siteName: string;
  at: Date;
  fields: { name: string; label: string; kind: string }[];
  values: Record<string, unknown>;
  adminUrl: string;
}

// Why: The subject must never contain what the visitor typed, and answers are HTML-escaped only here.
export function renderSubmissionMail(m: SubmissionMailInput): { subject: string; text: string; html: string } {
  const rows = m.fields
    .filter((f) => m.values[f.name] !== undefined && m.values[f.name] !== null && m.values[f.name] !== "")
    .map((f) => ({ label: f.label || f.name, value: answerText(m.values[f.name]) }));
  const subject = headerSafe(`New submission: ${m.formName} (${m.siteName})`).slice(0, 200);
  const text = [
    `New submission to "${m.formName}" on ${m.siteName}, ${when(m.at)}.`,
    "",
    ...rows.map((r) => `${r.label}:\n${r.value}\n`),
    `All submissions: ${m.adminUrl}`,
  ].join("\n");
  const html =
    `<p>New submission to <strong>${escapeHtml(m.formName)}</strong> on ${escapeHtml(m.siteName)}, ${escapeHtml(when(m.at))}.</p>` +
    `<table cellpadding="6" style="border-collapse:collapse">` +
    rows
      .map((r) => `<tr><th align="left" valign="top">${escapeHtml(r.label)}</th><td style="white-space:pre-wrap">${escapeHtml(r.value)}</td></tr>`)
      .join("") +
    `</table><p><a href="${escapeHtml(m.adminUrl)}">All submissions</a></p>`;
  return { subject, text, html };
}

export function renderDigestMail(m: { formName: string; siteName: string; count: number; hourStart: Date; adminUrl: string }): { subject: string; text: string; html: string } {
  const subject = headerSafe(`${m.count} more submissions: ${m.formName} (${m.siteName})`).slice(0, 200);
  const line = `"${m.formName}" on ${m.siteName} got ${m.count} more submissions in the hour from ${when(m.hourStart)} than are emailed one by one.`;
  return {
    subject,
    text: `${line}\n\nRead them in admin: ${m.adminUrl}`,
    html: `<p>${escapeHtml(line)}</p><p><a href="${escapeHtml(m.adminUrl)}">Read them in admin</a></p>`,
  };
}

export function submissionsUrl(base: string): string {
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  return `${base.slice(0, end)}/submissions`;
}
