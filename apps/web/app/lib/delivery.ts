import { createClient, type DeliveryContent, type ExperimentExposure } from "@paperboycms/client";

const API = process.env.PAPERBOY_API_URL ?? "http://localhost:8091";
const PUBLIC_KEY = process.env.PAPERBOY_PUBLIC_KEY ?? "pk_live_seed_public_key_value";
const PREVIEW_KEY = process.env.PAPERBOY_PREVIEW_KEY ?? "prv_seed_preview_key_value";

const published = createClient({ baseUrl: API, key: PUBLIC_KEY, fetchInit: { cache: "no-store" } });
const preview = createClient({ baseUrl: API, key: PREVIEW_KEY, fetchInit: { cache: "no-store" } });
const cms = (usePreview: boolean) => (usePreview ? preview : published);

export async function fetchBySlug(slug: string, locale: string, preview: boolean): Promise<DeliveryContent | null> {
  return cms(preview).getBySlug(slug, { locale, populate: 2 });
}

export async function fetchByPath(path: string, locale: string, preview: boolean): Promise<DeliveryContent | null> {
  return cms(preview).getByPath(path, { locale, populate: 2 });
}

export async function fetchStart(locale: string, preview: boolean): Promise<DeliveryContent | null> {
  return cms(preview).startPage({ locale, populate: 2 });
}

export async function fetchById(documentId: string, locale: string, preview: boolean): Promise<DeliveryContent | null> {
  return cms(preview).getById(documentId, { locale, populate: 2 });
}

export async function fetchList(type: string | null, locale: string, preview: boolean, parentId?: string): Promise<DeliveryContent[]> {
  // Why: The client already turns a 404 into an empty list; catching more here would show a wrong key as an empty list.
  const { items } = await cms(preview).list(type, { locale, populate: 0, parentId });
  return items;
}

export async function submitForm(input: {
  formId: string;
  values: Record<string, unknown>;
  elapsedMs: number;
  honeypot: string;
  turnstileToken?: string;
  locale?: string;
  idempotencyKey?: string;
  experiments?: ExperimentExposure[];
  visitorIp?: string;
}): Promise<
  { ok: true; submissionId: string; confirmation: { type: "message" | "redirect"; text?: unknown } }
  | { ok: false; fields: Record<string, string> }
> {
  const res = await published.submitForm(input.formId, {
    values: input.values,
    elapsedMs: input.elapsedMs,
    honeypot: input.honeypot,
    turnstileToken: input.turnstileToken,
    locale: input.locale,
    idempotencyKey: input.idempotencyKey,
    experiments: input.experiments,
    visitorIp: input.visitorIp,
  });
  return res.ok
    ? { ok: true, submissionId: res.submissionId, confirmation: res.confirmation }
    : res;
}

export async function reportExposures(exposures: ExperimentExposure[]): Promise<void> {
  if (!exposures.length) return;
  await published.reportTraffic({ exposures }).catch(() => undefined);
}
