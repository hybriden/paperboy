import { AiSchemaFieldSuggestions } from "./schema-catalog.js";
import { trimTrailingSlashes } from "./url.js";
import { isRecord } from "./values.js";

// Why: Tasks that need a model must refuse without a key, because returning the input as a result once passed for a real translation.

export const AI_TASKS = ["meta_title", "meta_description", "summarize", "improve", "alt_text", "translate", "rewrite", "variants", "write", "schema_fields"] as const;
export type AiTask = (typeof AI_TASKS)[number];

const REQUIRES_MODEL: ReadonlySet<AiTask> = new Set(["improve", "rewrite", "translate", "variants", "alt_text", "write", "schema_fields"]);

export class AiUnavailableError extends Error {
  constructor(detail?: string) {
    super(
      detail ??
        "AI is not configured — this task needs a real model. Add an API key in Settings → AI provider " +
          "(Anthropic, or any OpenAI-compatible endpoint), or set ANTHROPIC_API_KEY / OPENAI_API_KEY.",
    );
    this.name = "AiUnavailableError";
  }
}

export interface AiRequest {
  task: AiTask;
  input: string;
  targetLocale?: string;
  instruction?: string;
  context?: string;
}

export const AI_PROVIDERS = ["anthropic", "openai"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_REASONING_EFFORTS = ["minimal", "low", "medium", "high"] as const;
export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];
export const AI_RESULT_PROVIDERS = ["anthropic", "openai", "fallback"] as const;

export interface AiResult {
  result: string;
  provider: (typeof AI_RESULT_PROVIDERS)[number];
}

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  anthropic: "claude-haiku-4-5-20251001",
  openai: "gpt-4o-mini",
};

export interface AiConfig {
  provider?: AiProvider;
  apiKey?: string;
  model: string;
  baseUrl?: string;
  reasoningEffort?: AiReasoningEffort;
}

const providerOf = (cfg: AiConfig): AiProvider => cfg.provider ?? "anthropic";

export function localeDisplayName(locale: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

interface ChatRequest {
  system: string;
  user: string;
  image?: { base64: string; mediaType: string };
  maxTokens: number;
  timeoutMs: number;
}

function requireKey(cfg: AiConfig): string {
  if (!cfg.apiKey) throw new AiUnavailableError();
  return cfg.apiKey;
}

function errExcerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat ? ` — ${flat.slice(0, 200)}` : "";
}

interface ProviderFailure {
  ok: false;
  status: number;
  text: string;
}
type ProviderReply = { ok: true; data: Record<string, unknown> } | ProviderFailure;

async function postJson(url: string, headers: Record<string, string>, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<ProviderReply> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([ac.signal, signal]) : ac.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, text: await res.text().catch(() => "") };
    const data: unknown = await res.json();
    if (!isRecord(data)) throw new Error("The AI provider's reply is not a JSON object");
    return { ok: true, data };
  } finally {
    clearTimeout(timer);
  }
}

async function firstAccepted(
  attempt: (body: Record<string, unknown>) => Promise<ProviderReply>,
  preferred: Record<string, unknown>,
  fallbacks: Array<Record<string, unknown>>,
  rejectedPreference: RegExp,
): Promise<ProviderReply> {
  let reply = await attempt(preferred);
  for (const shape of fallbacks) {
    if (reply.ok || reply.status !== 400 || !rejectedPreference.test(reply.text)) break;
    reply = await attempt(shape);
  }
  return reply;
}

export async function postAnthropicMessages(
  cfg: AiConfig,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const key = requireKey(cfg);
  const attempt = (body: Record<string, unknown>) =>
    postJson("https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, body, timeoutMs, signal);
  // Why: Older models reject effort and adaptive thinking, and thinking tokens count against max_tokens.
  const effort = cfg.reasoningEffort;
  const thinks = effort === "medium" || effort === "high";
  const withEffort = {
    ...payload,
    output_config: { effort: effort === "minimal" ? "low" : effort },
    ...(thinks ? { thinking: { type: "adaptive" }, max_tokens: Math.max(Number(payload.max_tokens) || 0, 4096) } : {}),
  };
  const res = effort ? await firstAccepted(attempt, withEffort, [payload], /effort|output_config|thinking/i) : await attempt(payload);
  if (!res.ok) throw new Error(`Anthropic ${res.status}${errExcerpt(res.text)}`);
  return res.data;
}

// Why: Newer OpenAI models reject max_tokens, while many compatible servers accept only that name.
export async function postOpenAiChat(
  cfg: AiConfig,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const base = trimTrailingSlashes(cfg.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL);
  const url = `${base}/chat/completions`;
  const key = requireKey(cfg);
  const attempt = async (body: Record<string, unknown>): Promise<ProviderReply> => {
    const post = (shape: Record<string, unknown>) => postJson(url, { authorization: `Bearer ${key}` }, shape, timeoutMs, signal);
    const res = await post(body);
    if (res.ok || res.status !== 400 || !/max_tokens/.test(res.text) || !("max_tokens" in body)) return res;
    const { max_tokens, ...rest } = body;
    return post({ ...rest, max_completion_tokens: max_tokens });
  };
  const effort = cfg.reasoningEffort;
  const thinking = { type: effort === "minimal" || effort === "low" ? "disabled" : "enabled" };
  const res = effort
    ? await firstAccepted(attempt, { ...payload, reasoning_effort: effort }, [{ ...payload, thinking }, payload], /reasoning_effort|thinking/i)
    : await attempt(payload);
  if (!res.ok) throw new Error(`OpenAI-compatible ${res.status}${errExcerpt(res.text)}`);
  return res.data;
}

export function openAiMessageText(data: Record<string, unknown>): string {
  const choice: unknown = Array.isArray(data.choices) ? data.choices[0] : undefined;
  const message = isRecord(choice) ? choice.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  if (typeof content === "string") return content.trim();
  return Array.isArray(content) ? joinPartTexts(content) : "";
}

function joinPartTexts(parts: unknown[]): string {
  return parts
    .filter(isRecord)
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
}

function anthropicMessageText(data: Record<string, unknown>): string {
  const content: unknown[] = Array.isArray(data.content) ? data.content : [];
  return joinPartTexts(content.filter((b) => isRecord(b) && b.type === "text"));
}

export async function listAiModels(cfg: AiConfig, timeoutMs = 10_000): Promise<string[]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const openai = providerOf(cfg) === "openai";
    const url = openai
      ? `${trimTrailingSlashes(cfg.baseUrl?.trim() || DEFAULT_OPENAI_BASE_URL)}/models`
      : "https://api.anthropic.com/v1/models?limit=1000";
    const headers: Record<string, string> = openai
      ? { authorization: `Bearer ${requireKey(cfg)}` }
      : { "x-api-key": requireKey(cfg), "anthropic-version": "2023-06-01" };
    const res = await fetch(url, { headers, signal: ac.signal });
    if (!res.ok) throw new Error(`${openai ? "OpenAI-compatible" : "Anthropic"} ${res.status}${errExcerpt(await res.text().catch(() => ""))}`);
    const body: unknown = await res.json();
    const models = isRecord(body) ? (body.data ?? []) : body;
    if (!Array.isArray(models)) throw new Error("The endpoint's models listing is not in the expected {data:[{id}]} shape");
    const ids = models
      .map((m: unknown) => (isRecord(m) && typeof m.id === "string" ? m.id : ""))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return [...new Set(ids)];
  } finally {
    clearTimeout(timer);
  }
}

async function chat(cfg: AiConfig, req: ChatRequest): Promise<string> {
  let text: string;
  if (providerOf(cfg) === "openai") {
    const content = req.image
      ? [
          { type: "image_url", image_url: { url: `data:${req.image.mediaType};base64,${req.image.base64}` } },
          { type: "text", text: req.user },
        ]
      : req.user;
    const data = await postOpenAiChat(
      cfg,
      {
        model: cfg.model,
        max_tokens: req.maxTokens,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content },
        ],
      },
      req.timeoutMs,
    );
    text = openAiMessageText(data);
  } else {
    const content = req.image
      ? [
          { type: "image", source: { type: "base64", media_type: req.image.mediaType, data: req.image.base64 } },
          { type: "text", text: req.user },
        ]
      : req.user;
    const data = await postAnthropicMessages(
      cfg,
      { model: cfg.model, max_tokens: req.maxTokens, system: req.system, messages: [{ role: "user", content }] },
      req.timeoutMs,
    );
    text = anthropicMessageText(data);
  }
  if (!text) throw new Error("Empty AI response");
  return text;
}

const SYSTEM =
  "You are an expert editorial assistant inside a headless CMS. Follow the instruction exactly and return ONLY the requested text — no preamble, no quotes, no code fences. PRESERVE the input's formatting and markup: Markdown in → Markdown out (keep headings, lists, emphasis, links); plain text in → plain text out (do not add markup).";

function instruction(req: AiRequest): string {
  const ctx = req.context?.trim()
    ? `\n\nContext about the page this text belongs to (for tone and subject — do NOT copy it verbatim):\n${req.context.trim()}`
    : "";
  switch (req.task) {
    case "meta_title":
      return `Write a compelling SEO <title> (max 60 characters) for the following page content.\n\n${req.input}${ctx}`;
    case "meta_description":
      return `Write an SEO meta description (max 155 characters, active voice, no clickbait) summarising the following page content.\n\n${req.input}${ctx}`;
    case "summarize":
      return `Summarise the following content in one or two clear sentences.\n\n${req.input}${ctx}`;
    case "improve": {
      const lang = req.targetLocale ? `Respond in ${localeDisplayName(req.targetLocale)}.` : "Keep the same language as the input.";
      return `Improve the clarity, grammar and flow of the following text. Preserve its meaning, its formatting/markup, and keep a similar length. ${lang}\n\n${req.input}${ctx}`;
    }
    case "alt_text":
      return `Write concise, descriptive alt text (max 120 characters) for an image. The image's filename/description is:\n\n${req.input}${ctx}`;
    case "translate":
      return `Translate the following text into ${req.targetLocale ? localeDisplayName(req.targetLocale) : "the target language"}. Preserve meaning and tone.\n\n${req.input}${ctx}`;
    case "rewrite": {
      const lang = req.targetLocale ? `Respond in ${localeDisplayName(req.targetLocale)}.` : "Keep the same language as the input.";
      return `Rewrite the following text according to this instruction: "${req.instruction ?? "improve it"}". ${lang} Return ONLY the rewritten text.\n\n${req.input}${ctx}`;
    }
    case "variants": {
      const lang = req.targetLocale ? `Respond in ${localeDisplayName(req.targetLocale)}.` : "Same language as the input.";
      return `Write exactly 3 alternative versions of the following text — same intent, meaningfully different angles (e.g. punchier, warmer, more concrete). ${lang} Keep each roughly the same length as the original. Return ONLY a JSON array of 3 strings — no preamble, no code fences.\n\n${req.input}${ctx}`;
    }
    case "write":
      return `Write 2–4 well-crafted paragraphs about the following topic, as body text that could follow it in a document. Match the language of the topic. Return ONLY plain prose paragraphs separated by a blank line — no headings, no lists, no markdown syntax, no preamble.\n\nTopic:\n${req.input}${ctx}`;
    case "schema_fields":
      return [
        `You are configuring a content type in a headless CMS. Its schema.org @type is "${req.input}".`,
        `Propose the content fields this type needs so its delivered JSON-LD qualifies for the Google rich result of that @type (fall back to schema.org's required/recommended properties when Google defines none).`,
        `Return ONLY a JSON array (no code fences, no prose) of 4–8 objects, most impactful first:`,
        `{"prop": "<schema.org property it feeds>", "required": <true if the rich result requires it>, "field": {"name": "<camelCase>", "displayName": "<label>", "type": "<one of: text, markdown, richtext, boolean, number, datetime, select, link, image>", "localized": <true for human-language text>, "seoRole": "<ONLY for the universal meta — one of title, description, image, datePublished, dateModified, author, keywords>", "schemaProp": "<ONLY for @type-specific properties, e.g. startDate or offers.price — at most one dot>", "helpText": "<short editor hint>"}}`,
        `Rules: every suggestion carries EITHER seoRole OR schemaProp, never both and never neither. Use the universal seoRole for title/description/image/dates/author/keywords; use schemaProp for everything specific to "${req.input}".`,
        req.context?.trim() ? `The type already has these fields (do NOT re-propose properties they cover):\n${req.context.trim()}` : "",
      ].filter(Boolean).join("\n");
  }
}

export function normalizeSchemaFields(raw: string): string {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const tryParse = (s: string): string | null => {
    try {
      const parsed = AiSchemaFieldSuggestions.safeParse(JSON.parse(s));
      return parsed.success ? JSON.stringify(parsed.data) : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(text);
  if (direct) return direct;
  const embedded = text.match(/\[[\s\S]*\]/);
  const fromEmbedded = embedded ? tryParse(embedded[0]) : null;
  if (fromEmbedded) return fromEmbedded;
  throw new Error("the model returned an unusable field-suggestion list");
}

async function callModel(req: AiRequest, cfg: AiConfig): Promise<string> {
  return chat(cfg, { system: SYSTEM, user: instruction(req), maxTokens: 1024, timeoutMs: 20_000 });
}

function fallback(req: AiRequest): string {
  const clean = req.input.replace(/\s+/g, " ").trim();
  const truncate = (s: string, n: number) => {
    if (s.length <= n) return s;
    const cut = s.slice(0, n);
    const sp = cut.lastIndexOf(" ");
    return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
  };
  switch (req.task) {
    case "meta_title": {
      const firstLine = clean.split(/[.!?\n]/)[0]?.trim() || clean;
      return truncate(firstLine, 60);
    }
    case "meta_description":
      return truncate(clean, 155);
    case "summarize": {
      const sentence = clean.match(/^.*?[.!?](\s|$)/)?.[0]?.trim();
      return sentence || truncate(clean, 160);
    }
    default:
      throw new AiUnavailableError();
  }
}

function normalizeVariants(raw: string): string {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const tryParse = (s: string): string | null => {
    try {
      const arr = JSON.parse(s) as unknown;
      if (Array.isArray(arr) && arr.length && arr.every((x) => typeof x === "string")) return JSON.stringify(arr);
    } catch { /* Why: Text that is not JSON is handled below. */ }
    return null;
  };
  const direct = tryParse(text);
  if (direct) return direct;
  const embedded = text.match(/\[[\s\S]*\]/);
  if (embedded) {
    const fromEmbedded = tryParse(embedded[0]);
    if (fromEmbedded) return fromEmbedded;
  }
  return JSON.stringify([text]);
}

function normalizeResult(task: AiTask, result: string): string {
  if (task === "variants") return normalizeVariants(result);
  if (task === "schema_fields") return normalizeSchemaFields(result);
  return result;
}

export async function aiAssist(req: AiRequest, cfg: AiConfig): Promise<AiResult> {
  // Why: Only the file name is known here, and alt text made from it would be a guess presented as a description.
  if (req.task === "alt_text") {
    throw new AiUnavailableError(
      "Alt text must come from the image itself — call POST /ai/alt-text (vision), which sends the image bytes. /ai/assist only sees the filename.",
    );
  }
  const needsModel = REQUIRES_MODEL.has(req.task);
  if (!cfg.apiKey) {
    if (needsModel) throw new AiUnavailableError();
    return { result: fallback(req), provider: "fallback" };
  }
  try {
    const result = await callModel(req, cfg);
    return { result: normalizeResult(req.task, result), provider: providerOf(cfg) };
  } catch (err) {
    if (needsModel) {
      throw new AiUnavailableError(
        `AI provider call failed (${err instanceof Error ? err.message : "unknown error"}) — try again, or check the key/model in Settings → AI provider.`,
      );
    }
    return { result: fallback(req), provider: "fallback" };
  }
}

const ALT_SYSTEM =
  "You write alt text for images in a CMS. Describe what is IN the image for a person who cannot see it: subject, action, setting. Be specific and concise (max 120 characters). Do not start with 'Image of' or 'Photo of'. Return ONLY the alt text — no quotes, no preamble.";

export interface AiAltTextRequest {
  imageBase64: string;
  mediaType: string;
  filename?: string;
}

function trimAtWord(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).trim();
}

export async function aiImageAltText(req: AiAltTextRequest, cfg: AiConfig): Promise<AiResult> {
  if (!cfg.apiKey) throw new AiUnavailableError();
  try {
    const text = await chat(cfg, {
      system: ALT_SYSTEM,
      user: `Write alt text for this image.${req.filename ? ` (Filename, as a weak hint only: ${req.filename})` : ""}`,
      image: { base64: req.imageBase64, mediaType: req.mediaType },
      maxTokens: 256,
      timeoutMs: 30_000,
    });
    return { result: trimAtWord(text, 200), provider: providerOf(cfg) };
  } catch (err) {
    if (err instanceof AiUnavailableError) throw err;
    throw new AiUnavailableError(
      `AI provider call failed (${err instanceof Error ? err.message : "unknown error"}) — try again, or check the key/model in Settings → AI provider.`,
    );
  }
}

const TRANSLATE_SYSTEM =
  "You are a professional translator inside a headless CMS. Translate each input string into the requested language, preserving meaning, tone, and any Markdown/HTML formatting. Return ONLY a JSON array of the translated strings, in the same order and with the same length as the input — no preamble, no code fences.";

async function callModelTranslate(texts: string[], targetLocale: string, cfg: AiConfig): Promise<string[]> {
  const prompt = `Translate each string in this JSON array into ${localeDisplayName(targetLocale)}. Return ONLY a JSON array of translations, same order and length.\n\n${JSON.stringify(texts)}`;
  let text = await chat(cfg, { system: TRANSLATE_SYSTEM, user: prompt, maxTokens: 8192, timeoutMs: 30_000 });
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let arr: unknown;
  try {
    arr = JSON.parse(text);
  } catch {
    throw new AiUnavailableError("The model did not return a JSON array of translations — try again, or check the model in Settings → AI provider.");
  }
  if (!Array.isArray(arr) || !arr.every((x) => typeof x === "string")) throw new Error("Bad translate response");
  return arr;
}

export async function aiTranslateBatch(
  texts: string[],
  targetLocale: string,
  cfg: AiConfig,
): Promise<{ results: string[]; provider: AiResult["provider"] }> {
  if (!texts.length) return { results: [], provider: providerOf(cfg) };
  if (!cfg.apiKey) throw new AiUnavailableError();
  const results = await callModelTranslate(texts, targetLocale, cfg);
  if (results.length !== texts.length) {
    throw new Error(`Translation returned ${results.length} strings for ${texts.length} inputs — the batch is unusable`);
  }
  return { results, provider: providerOf(cfg) };
}
