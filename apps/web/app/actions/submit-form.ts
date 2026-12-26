"use server";

import type { ExperimentExposure } from "@paperboycms/client";
import { headers } from "next/headers";
import { submitForm } from "../lib/delivery";

// Why: Next keeps a visitor's own X-Forwarded-For, so falling back to it would let a bot pick a new address for every request.
async function visitorIp(): Promise<string | undefined> {
  const name = process.env.PAPERBOY_CLIENT_IP_HEADER?.trim();
  if (!name) return undefined;
  return (await headers()).get(name)?.split(",")[0]?.trim() || undefined;
}

// Why: The form mints the idempotency key; one minted here would differ on every retry and never deduplicate.
export async function submitFormAction(input: {
  formId: string;
  values: Record<string, unknown>;
  elapsedMs: number;
  honeypot: string;
  turnstileToken?: string;
  locale?: string;
  idempotencyKey: string;
  experiments?: ExperimentExposure[];
}): Promise<
  { ok: true; confirmation: { type: string; text?: unknown } } | { ok: false; fields: Record<string, string> }
> {
  try {
    const res = await submitForm({ ...input, visitorIp: await visitorIp() });
    return res.ok ? { ok: true, confirmation: res.confirmation } : res;
  } catch {
    // Why: The transport error can carry internal detail, so the visitor only gets a neutral message.
    return { ok: false, fields: { _form: "Sorry — the form could not be sent just now. Please try again." } };
  }
}
