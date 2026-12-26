import {
  dispatchWebhooks,
  formSiteId,
  getSiteById,
  loadPublishedForm,
  recordFormConversions,
  resolveDefaultLocale,
  resolveMailRuntimeConfig,
  sendDueMail,
  type MailConfig,
  submitForm,
  verifyDeliveryKey,
  audit,
} from "@paperboy/db";
import { EXPERIMENT_ARMS, MAX_ANSWER_LENGTH, checkSpamHeuristics } from "@paperboy/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { nanoid } from "nanoid";
import { z } from "zod";

// Why: This route has no CSRF check, which is only safe while it never reads req.user, req.accessCtx or the session.

const SubmitBody = z.object({
  values: z.record(z.string(), z.unknown()).default({}),
  honeypot: z.string().max(200).optional(),
  elapsedMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(),
  turnstileToken: z.string().max(4096).optional(),
  locale: z.string().max(20).optional(),
  experiments: z.array(z.object({ id: z.number().int().positive(), arm: z.enum(EXPERIMENT_ARMS) })).max(10).optional(),
});

const FormParams = z.object({ documentId: z.string() });

const SubmitOk = z.object({
  ok: z.literal(true),
  submissionId: z.string(),
  confirmation: z.object({
    type: z.enum(["message", "redirect"]),
    text: z.unknown().optional(),
    redirectTo: z.object({ href: z.string(), text: z.string().optional() }).nullable().optional(),
  }),
});

const SubmitInvalid = z.object({
  ok: z.literal(false),
  error: z.literal("validation"),
  fields: z.record(z.string(), z.string()),
});

const SubmitError = z.object({ error: z.string(), message: z.string() });

const TurnstileResult = z.object({ success: z.unknown() });
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

async function verifyTurnstile(
  secret: string | undefined,
  token: string | undefined,
  remoteIp: string | undefined,
): Promise<boolean> {
  if (!secret) return false;
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    return TurnstileResult.parse(await res.json()).success === true;
  } catch {
    return false;
  }
}

function allowedOrigins(site: { canonicalBaseUrl?: string | null; previewBaseUrl?: string | null } | null): string[] {
  const out: string[] = [];
  for (const raw of [site?.canonicalBaseUrl, site?.previewBaseUrl]) {
    if (!raw) continue;
    try {
      out.push(new URL(raw).origin);
    } catch {
      // Why: A malformed configured URL grants no origin.
    }
  }
  return out;
}

function presentedKey(req: FastifyRequest): string {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  const key = req.headers["x-api-key"];
  return typeof key === "string" ? key : "";
}

const headerText = (value: string | string[] | undefined): string | undefined => (typeof value === "string" ? value : undefined);

function textLength(value: unknown): number {
  if (typeof value === "string") return value.length;
  return Array.isArray(value) ? value.reduce<number>((n, x) => n + textLength(x), 0) : 0;
}

type PublishedForm = NonNullable<Awaited<ReturnType<typeof loadPublishedForm>>>;
type AcceptedSubmission = Extract<Awaited<ReturnType<typeof submitForm>>, { ok: true }>;

async function afterSubmission(
  app: FastifyInstance,
  s: { siteId: string; formId: string; form: PublishedForm; result: AcceptedSubmission; mail: MailConfig | null; experiments: z.infer<typeof SubmitBody>["experiments"]; ip: string },
): Promise<void> {
  const { siteId, formId, form, result, mail } = s;
  if (s.experiments?.length) await recordFormConversions(app.db, siteId, s.experiments);
  await audit(app.db, {
    siteId,
    action: "form.submitted",
    documentId: formId,
    detail: { submissionId: result.submissionId, locale: form.locale },
    // Why: An IP is personal data, and erasing a visitor's submissions does not reach the audit log.
    ip: form.settings.captureMetadata ? s.ip : undefined,
  });
  if (result.mailQueued && mail) {
    void sendDueMail(app.db, mail, { submissionId: result.submissionId }).catch((err: unknown) =>
      app.log.error({ err }, "form email attempt failed"),
    );
  }
  if (form.settings.notifyWebhooks) {
    void dispatchWebhooks(app.db, {
      event: "form.submitted",
      formId,
      formName: form.name,
      submissionId: result.submissionId,
      siteId,
      locale: form.locale,
      at: new Date().toISOString(),
      notifyEmail: form.settings.notifyEmail || undefined,
      values: result.values,
      fields: form.spec.fields
        .filter((f) => f.kind !== "static" && f.name)
        .map((f) => ({ name: f.name, label: f.label, kind: f.kind })),
    }).catch((err: unknown) => app.log.error({ err }, "form.submitted webhook dispatch failed"));
  }
}

export async function registerSubmitRoutes(appBase: FastifyInstance): Promise<void> {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  app.post(
    "/forms/:documentId/submissions",
    {
      config: {
        cors: false,
        // Why: The form id is chosen by the sender, so including it in the key would give every random id a fresh limit.
        rateLimit: {
          max: () => app.formConfig.submitRateMax,
          timeWindow: "1 minute",
          keyGenerator: (req: FastifyRequest) => `form-submit:${req.ip}`,
        },
      },
      schema: {
        tags: ["delivery"],
        summary: "Submit a form (public)",
        description:
          "Accepts one submission for a published Form in the site the delivery key belongs to. " +
          "Answers are validated server-side against the form's current published definition; " +
          "invalid input returns 422 with one message per field. Never authenticated by cookie.",
        params: z.object({ documentId: z.string().min(1).max(64) }),
        body: SubmitBody,
        response: { 202: SubmitOk, 401: SubmitError, 404: SubmitError, 413: SubmitError, 422: SubmitInvalid },
      },
    },
    async (req, reply) => {
      const resolved = await verifyDeliveryKey(app.db, presentedKey(req));
      if (!resolved) return reply.code(401).send({ error: "unauthorized", message: "Invalid or missing API key" });

      const { documentId } = req.params;
      const body = req.body;

      // Why: Without CORS headers on errors the browser shows a network error instead of the field messages, and spam drops look different.
      const site = await getSiteById(app.db, resolved.siteId);
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
      if (origin && allowedOrigins(site).includes(origin)) {
        reply.header("Access-Control-Allow-Origin", origin);
        reply.header("Vary", "Origin");
      }

      const spam = checkSpamHeuristics({ honeypot: body.honeypot, elapsedMs: body.elapsedMs });
      if (!spam.ok) {
        await audit(app.db, {
          siteId: resolved.siteId,
          action: "form.submission_rejected",
          documentId,
          detail: { reason: spam.reason },
        });
        return reply.code(202).send({
          ok: true,
          // Why: A constant id would tell a bot that its submission was dropped.
          submissionId: `sub_${nanoid(18)}`,
          confirmation: { type: "message" as const },
        });
      }

      const totalLength = Object.values(body.values).reduce<number>((n, v) => n + textLength(v), 0);
      if (totalLength > MAX_ANSWER_LENGTH * 20) {
        return reply.code(413).send({ error: "payload_too_large", message: "The submission is too large." });
      }

      const locale = body.locale ?? (await resolveDefaultLocale(app.db, resolved.siteId));

      const form = await loadPublishedForm(app.db, resolved.siteId, documentId, locale);
      if (!form) return reply.code(404).send({ error: "not_found", message: "Form not found or not published." });

      if (form.spec.turnstile) {
        const okToken = await verifyTurnstile(app.formConfig.turnstileSecret, body.turnstileToken, req.ip);
        if (!okToken) {
          return reply.code(422).send({
            ok: false as const,
            error: "validation" as const,
            fields: {
              _form: app.formConfig.turnstileSecret
                ? "The anti-spam check did not pass. Please try again."
                : "This form requires a Turnstile challenge, but no Turnstile secret is configured on the server.",
            },
          });
        }
      }

      const resolvedMail: { config: MailConfig | null } = { config: null };
      const result = await submitForm(app.db, {
        siteId: resolved.siteId,
        formId: documentId,
        locale,
        values: body.values,
        meta: {
          ip: req.ip,
          userAgent: headerText(req.headers["user-agent"]),
          referer: headerText(req.headers.referer),
        },
        idempotencyKey: headerText(req.headers["idempotency-key"])?.slice(0, 120),
        defaultRetentionDays: app.formConfig.retentionDays,
        mail: async () => {
          resolvedMail.config = (await resolveMailRuntimeConfig(app.db, app.mailEnv)).config;
          return resolvedMail.config;
        },
      });

      if (!result.ok) {
        return reply.code(422).send({ ok: false as const, error: "validation" as const, fields: result.fields });
      }

      if (!result.replayed) {
        await afterSubmission(app, {
          siteId: resolved.siteId,
          formId: documentId,
          form,
          result,
          mail: resolvedMail.config,
          experiments: body.experiments,
          ip: req.ip,
        });
      }

      return reply.code(202).send({
        ok: true as const,
        submissionId: result.submissionId,
        confirmation: {
          type: form.spec.confirmation,
          text: form.spec.confirmationText,
          redirectTo: form.spec.redirectTo,
        },
      });
    },
  );

  app.options("/forms/:documentId/submissions", { schema: { hide: true }, config: { cors: false } }, async (req, reply) => {
    const siteId = await formSiteId(app.db, FormParams.parse(req.params).documentId);
    const site = siteId ? await getSiteById(app.db, siteId) : null;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    if (origin && allowedOrigins(site).includes(origin)) {
      reply.header("Access-Control-Allow-Origin", origin);
      reply.header("Access-Control-Allow-Headers", "content-type, authorization, x-api-key, idempotency-key");
      reply.header("Access-Control-Allow-Methods", "POST, OPTIONS");
      reply.header("Access-Control-Max-Age", "600");
      reply.header("Vary", "Origin");
    }
    return reply.code(204).send();
  });
}
