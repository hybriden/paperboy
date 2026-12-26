import { z } from "zod";
import safe from "safe-regex";
import { type BlockTypeResolver, ISO_8601 } from "./content-types.js";
import { isRecord } from "./values.js";

export const FORM_FIELD_KINDS = [
  "text", "email", "textarea", "number", "date",
  "select", "radio", "checkbox", "consent", "static",
] as const;
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

const BLOCK_KIND: Record<string, FormFieldKind> = {
  FormTextField: "text",
  FormEmailField: "email",
  FormTextareaField: "textarea",
  FormNumberField: "number",
  FormDateField: "date",
  FormSelectField: "select",
  FormRadioField: "radio",
  FormCheckboxField: "checkbox",
  FormConsentField: "consent",
  FormStaticText: "static",
};

export interface FormChoice {
  value: string;
  label: string;
}

export interface FormFieldSpec {
  kind: FormFieldKind;
  name: string;
  label: string;
  required: boolean;
  helpText?: string;
  placeholder?: string;
  errorMessage?: string;
  rows?: number;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  choices?: FormChoice[];
  heading?: string;
  text?: unknown;
}

export interface FormSpec {
  title: string;
  intro?: unknown;
  fields: FormFieldSpec[];
  submitLabel: string;
  confirmation: "message" | "redirect";
  confirmationText?: unknown;
  redirectTo?: { href: string; text?: string } | null;
  turnstile: boolean;
  honeypotField: string;
  minFillMs: number;
}

export const HONEYPOT_FIELD = "pb_contact_reason";

export const MIN_FILL_MS = 2500;

export type SpamVerdict = { ok: true } | { ok: false; reason: "honeypot" | "too_fast" };

export function checkSpamHeuristics(input: { honeypot?: unknown; elapsedMs?: unknown }): SpamVerdict {
  const hp = input.honeypot;
  if (typeof hp === "string" && hp.trim() !== "") return { ok: false, reason: "honeypot" };
  const elapsed = typeof input.elapsedMs === "number" ? input.elapsedMs : Number(input.elapsedMs);
  // Why: A missing timer is no evidence of a bot, since scripts can be off or the page cached.
  if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < MIN_FILL_MS) return { ok: false, reason: "too_fast" };
  return { ok: true };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const parseBool = (v: unknown): boolean | undefined => {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === 0) return v === 1;
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off", ""].includes(s)) return false;
  return undefined;
};

export function parseChoices(raw: unknown): FormChoice[] {
  return str(raw)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const bar = line.indexOf("|");
      if (bar === -1) return { value: line, label: line };
      const value = line.slice(0, bar).trim();
      const label = line.slice(bar + 1).trim();
      return { value: value || label, label: label || value };
    })
    .filter((c) => c.value !== "");
}

export function fieldSpecFromBlock(blockType: string, inline: Record<string, unknown>): FormFieldSpec | null {
  const kind = BLOCK_KIND[blockType];
  if (!kind) return null;

  if (kind === "static") {
    return { kind, name: "", label: "", required: false, heading: str(inline.heading) || undefined, text: inline.text ?? undefined };
  }

  const name = str(inline.name).trim();
  if (!name) return null;

  const base: FormFieldSpec = {
    kind,
    name,
    label: str(inline.label),
    // Why: Consent that can be skipped is not consent, so the editor's setting is ignored here.
    required: kind === "consent" ? true : parseBool(inline.required) === true,
    helpText: str(inline.helpText) || undefined,
    placeholder: str(inline.placeholder) || undefined,
    errorMessage: str(inline.errorMessage) || undefined,
  };

  if (kind === "text" || kind === "textarea") {
    base.minLength = num(inline.minLength);
    base.maxLength = num(inline.maxLength);
    base.pattern = str(inline.pattern) || undefined;
    if (kind === "textarea") base.rows = num(inline.rows) ?? 5;
  }
  if (kind === "number") {
    base.min = num(inline.min);
    base.max = num(inline.max);
  }
  if (kind === "select" || kind === "radio") base.choices = parseChoices(inline.choices);
  return base;
}

export type SharedBlockResolver = (documentId: string) => { blockType: string; data: Record<string, unknown> } | undefined;

function readFieldBlock(b: Record<string, unknown>, sharedBlock: SharedBlockResolver | undefined): ReturnType<SharedBlockResolver> {
  const payload = b.inline ?? b.data;
  if (isRecord(payload)) return { blockType: str(b.blockType), data: payload };
  const content = b.shared === true && isRecord(b.content) ? b.content : undefined;
  if (content && isRecord(content.data)) {
    return { blockType: typeof content.type === "string" ? content.type : str(b.blockType), data: content.data };
  }
  const ref = typeof b.ref === "string" ? b.ref : str(content?.documentId);
  return ref ? sharedBlock?.(ref) : undefined;
}

function redirectTarget(link: unknown): FormSpec["redirectTo"] {
  if (!isRecord(link) || typeof link.href !== "string") return null;
  return { href: link.href, text: typeof link.text === "string" ? link.text : undefined };
}

export function formSpecFrom(data: Record<string, unknown>, opts: { sharedBlock?: SharedBlockResolver } = {}): FormSpec {
  const area: unknown[] = Array.isArray(data.fields) ? data.fields : [];
  const fields: FormFieldSpec[] = [];
  const seen = new Set<string>();
  for (const raw of area) {
    const block = isRecord(raw) ? readFieldBlock(raw, opts.sharedBlock) : undefined;
    if (!block) continue;
    const spec = fieldSpecFromBlock(block.blockType, block.data);
    if (!spec) continue;
    if (spec.name && seen.has(spec.name)) continue;
    if (spec.name) seen.add(spec.name);
    fields.push(spec);
  }

  const confirmation = str(data.confirmation) === "redirect" ? "redirect" : "message";
  return {
    title: str(data.title),
    intro: data.intro ?? undefined,
    fields,
    submitLabel: str(data.submitLabel) || "Send",
    confirmation,
    confirmationText: data.confirmationText ?? undefined,
    redirectTo: redirectTarget(data.redirectTo),
    turnstile: str(data.spamProtection) === "heuristics+turnstile",
    honeypotField: HONEYPOT_FIELD,
    minFillMs: MIN_FILL_MS,
  };
}

export const MAX_ANSWER_LENGTH = 5000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function coerceSubmissionValues(spec: FormSpec, raw: Record<string, unknown>): Record<string, unknown> {
  // Why: Unknown keys are kept so the strict schema can reject them; dropping them would lose answers silently.
  const out: Record<string, unknown> = { ...raw };
  for (const f of spec.fields) {
    if (f.kind === "static" || !(f.name in raw)) continue;
    const v = raw[f.name];
    switch (f.kind) {
      case "number": {
        const n = num(v);
        out[f.name] = n ?? v;
        break;
      }
      case "checkbox":
      case "consent":
        out[f.name] = v == null ? false : (parseBool(v) ?? v);
        break;
      default:
        out[f.name] = typeof v === "string" ? v.trim() : v;
    }
    // Why: Browsers send skipped fields as "", which the optional validator refuses, so blank optional answers must be removed first.
    if (!f.required && out[f.name] === "") delete out[f.name];
  }
  return out;
}

const fieldTitle = (f: FormFieldSpec): string => f.label || f.name;

function missingMessage(f: FormFieldSpec): string | undefined {
  // Why: A missing key fails the type check before any refine runs, so the editor's own message has to be set here too.
  return f.required ? (f.errorMessage ?? `"${fieldTitle(f)}" is required.`) : f.errorMessage;
}

function emailSchema(f: FormFieldSpec): z.ZodType {
  return z
    .string({ error: missingMessage(f) })
    .max(MAX_ANSWER_LENGTH)
    .regex(EMAIL_RE, f.errorMessage ?? `Enter a valid email address for "${fieldTitle(f)}".`);
}

function numberSchema(f: FormFieldSpec): z.ZodType {
  let n = z.number({ error: missingMessage(f) ?? `"${fieldTitle(f)}" must be a number.` });
  if (f.min != null) n = n.min(f.min, f.errorMessage ?? `"${fieldTitle(f)}" must be ${f.min} or more.`);
  if (f.max != null) n = n.max(f.max, f.errorMessage ?? `"${fieldTitle(f)}" must be ${f.max} or less.`);
  return n;
}

function dateSchema(f: FormFieldSpec): z.ZodType {
  // Why: Date.parse accepts "1" and the regex accepts month 13, so both checks are needed.
  return z
    .string({ error: missingMessage(f) })
    .max(40)
    .refine((v) => v === "" || (ISO_8601.test(v) && !Number.isNaN(Date.parse(v))), {
      error: f.errorMessage ?? `Enter a valid date for "${fieldTitle(f)}".`,
    });
}

function choiceSchema(f: FormFieldSpec): z.ZodType {
  const base = z.string({ error: missingMessage(f) });
  const values = (f.choices ?? []).map((c) => c.value);
  if (!values.length) return base.max(MAX_ANSWER_LENGTH);
  return base.refine((v) => values.includes(v), { error: f.errorMessage ?? `Choose one of: ${values.join(", ")}.` });
}

function textSchema(f: FormFieldSpec): z.ZodType {
  const maxLength = f.maxLength ?? MAX_ANSWER_LENGTH;
  let t = z
    .string({ error: missingMessage(f) })
    .max(maxLength, f.errorMessage ?? `"${fieldTitle(f)}" is too long (max ${maxLength} characters).`);
  if (f.minLength != null) t = t.min(f.minLength, f.errorMessage ?? `"${fieldTitle(f)}" must be at least ${f.minLength} characters.`);
  // Why: One anonymous submission could block the event loop through a backtracking pattern, and a length cap does not prevent it.
  if (f.pattern && safe(f.pattern)) {
    try {
      t = t.regex(new RegExp(f.pattern), f.errorMessage ?? `"${fieldTitle(f)}" is not in the expected format.`);
    } catch {
      // Why: An invalid stored pattern must never stop a real visitor.
    }
  }
  return t;
}

function answerSchema(f: FormFieldSpec): z.ZodType {
  switch (f.kind) {
    case "email":
      return emailSchema(f);
    case "number":
      return numberSchema(f);
    case "date":
      return dateSchema(f);
    case "checkbox":
      return z.boolean({ error: f.errorMessage ?? `"${fieldTitle(f)}" must be ticked or left unticked.` });
    case "consent":
      return z.literal(true, { error: f.errorMessage ?? `Please confirm "${fieldTitle(f)}" to continue.` });
    case "select":
    case "radio":
      return choiceSchema(f);
    default:
      return textSchema(f);
  }
}

function requiredAnswerSchema(f: FormFieldSpec): z.ZodType {
  const error = f.errorMessage ?? `"${fieldTitle(f)}" is required.`;
  if (f.kind === "checkbox") return z.literal(true, { error });
  return answerSchema(f).refine((v) => v !== "" && v !== null && v !== undefined, { error });
}

export function submissionSchemaFor(spec: FormSpec): z.ZodType<Record<string, unknown>> {
  const shape: Record<string, z.ZodType> = {};
  for (const f of spec.fields) {
    if (f.kind === "static") continue;
    shape[f.name] = f.required ? requiredAnswerSchema(f) : answerSchema(f).optional().nullable();
  }
  return z.object(shape).strict();
}

export function submissionErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "_form";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

export function fieldSnapshot(spec: FormSpec): { name: string; label: string; kind: FormFieldKind }[] {
  return spec.fields
    .filter((f) => f.kind !== "static" && f.name)
    .map((f) => ({ name: f.name, label: f.label, kind: f.kind }));
}

export const FORM_TYPE_NAME = "Form";
export function isFormType(typeName: string): boolean {
  return typeName === FORM_TYPE_NAME;
}

export function isFormFieldType(typeName: string): boolean {
  return typeName in BLOCK_KIND;
}

const KEY_TRANSLITERATIONS: Record<string, string> = {
  æ: "ae", ø: "oe", å: "aa", ä: "ae", ö: "oe", ü: "ue", ß: "ss", ð: "d", þ: "th",
};

export function fieldKeyFromLabel(label: string): string {
  const words = label
    .toLowerCase()
    .replace(/[æøåäöüßðþ]/g, (c) => KEY_TRANSLITERATIONS[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return "";
  const key = words.map((w, i) => (i === 0 ? w : w.replace(/^./, (c) => c.toUpperCase()))).join("");
  return (/^[0-9]/.test(key) ? `f${key}` : key).slice(0, 60);
}

export function duplicateFieldKeys(area: readonly unknown[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const b of area) {
    if (!isRecord(b)) continue;
    if (typeof b.blockType !== "string" || !isFormFieldType(b.blockType)) continue;
    const payload = b.inline ?? b.data;
    if (!isRecord(payload)) continue;
    const key = typeof payload.name === "string" ? payload.name.trim() : "";
    if (!key) continue;
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  return duplicates;
}

export type { BlockTypeResolver };
