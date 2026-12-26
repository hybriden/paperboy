import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AI_PROVIDERS, AI_REASONING_EFFORTS, trimTrailingSlashes } from "@paperboy/shared";
import { type AiConfigStatus, type AiProviderName, type AiReasoningEffortName, api } from "../../../lib/api.js";
import { oneOf } from "../../../lib/narrow.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";
import { UNDECRYPTABLE_KEY } from "./undecryptable-key.js";

/* ----------------------------- AI assistant ------------------------------- */
const PROVIDER_LABELS: Record<AiProviderName, string> = { anthropic: "Anthropic (Claude)", openai: "OpenAI-compatible" };
const MODEL_EXAMPLE: Record<AiProviderName, string> = { anthropic: "claude-haiku-4-5-20251001", openai: "gpt-4o-mini" };

/** null = untouched (shows the saved value). */
interface AiDraft {
  apiKey: string;
  provider: AiProviderName | null;
  model: string | null;
  baseUrl: string | null;
  /** "" = the provider's default. */
  effort: AiReasoningEffortName | "" | null;
}

const UNTOUCHED: AiDraft = { apiKey: "", provider: null, model: null, baseUrl: null, effort: null };

/** What a save sends: undefined = unchanged, null = cleared. */
function aiConfigInput({ apiKey, provider, model, baseUrl, effort }: AiDraft): Parameters<typeof api.setAiConfig>[0] {
  const cleared = (value: string | null) => (value === null ? undefined : value.trim() || null);
  return {
    provider: provider ?? undefined, // untouched = unchanged
    apiKey: apiKey.trim() || undefined, // blank = keep current
    model: cleared(model),
    baseUrl: cleared(baseUrl),
    reasoningEffort: effort === null ? undefined : effort || null,
  };
}

const providerOf = (draft: AiDraft, status: AiConfigStatus | undefined): AiProviderName => draft.provider ?? status?.provider ?? "anthropic";

const providerChanged = (draft: AiDraft, status: AiConfigStatus | undefined): boolean => draft.provider !== null && draft.provider !== status?.provider;

/** The typed value, else the saved one, which belongs to the saved provider only. */
function savedUnlessSwitched(draft: AiDraft, status: AiConfigStatus | undefined, key: "model" | "baseUrl"): string {
  return draft[key] ?? (providerChanged(draft, status) ? "" : (status?.[key] ?? ""));
}

function keyPlaceholder(draft: AiDraft, status: AiConfigStatus | undefined): string {
  if (!status?.configured || providerChanged(draft, status)) return providerOf(draft, status) === "openai" ? "sk-…" : "sk-ant-…";
  // A stored key is bound to its base URL server-side: moving the URL without
  // re-entering the key clears it (it must never reach a host it wasn't saved for).
  const baseUrlChanged = draft.baseUrl !== null && (trimTrailingSlashes(draft.baseUrl.trim()) || null) !== status.baseUrl;
  return baseUrlChanged ? "re-enter the key for the new base URL" : "•••••••• (leave blank to keep)";
}

function endpointHost(status: AiConfigStatus): string | null {
  if (status.provider !== "openai" || !status.baseUrl) return null;
  try {
    return new URL(status.baseUrl).host;
  } catch {
    return status.baseUrl;
  }
}

function aiStatusText(status: AiConfigStatus | undefined): string {
  if (!status) return "…";
  const host = endpointHost(status);
  const ending = `(ending ••${status.last4}${host ? `, ${host}` : ""})`;
  switch (status.source) {
    case "db":
      return `${PROVIDER_LABELS[status.provider]} key configured in the CMS ${ending}`;
    case "env":
      return `Using the ${status.provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY"} environment value ${ending}`;
    case "undecryptable":
      return UNDECRYPTABLE_KEY;
    case "none":
      return "No key configured — the writing assistant is offline (only basic SEO truncation works).";
  }
}

interface AiFieldsProps {
  status: AiConfigStatus | undefined;
  draft: AiDraft;
  onChange: (p: Partial<AiDraft>) => void;
}

/** What only an OpenAI-compatible endpoint has. */
function EndpointFields({ status, draft, onChange }: AiFieldsProps) {
  return (
    <>
      <label className="text-sm" style={{ minWidth: 150 }} title="How hard a reasoning model thinks. Sent as reasoning_effort, with a GLM-style thinking fallback; endpoints that support neither ignore it.">
        <span className="field-label">Reasoning effort</span>
        <select
          aria-label="Reasoning effort"
          className="field-input"
          value={draft.effort ?? status?.reasoningEffort ?? ""}
          onChange={(e) => onChange({ effort: e.target.value === "" ? "" : oneOf(AI_REASONING_EFFORTS, e.target.value) })}
        >
          <option value="">Provider default</option>
          <option value="minimal">Minimal</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
      </label>
      <label className="grow text-sm" style={{ minWidth: 260 }}>
        <span className="field-label">Base URL</span>
        <input
          aria-label="Base URL"
          className="field-input"
          inputMode="url"
          placeholder="https://api.openai.com/v1"
          value={savedUnlessSwitched(draft, status, "baseUrl")}
          onChange={(e) => onChange({ baseUrl: e.target.value })}
        />
      </label>
    </>
  );
}

function AiFields({ status, draft, onChange, models, onProviderChange }: AiFieldsProps & { models: string[] | null; onProviderChange: () => void }) {
  const activeProvider = providerOf(draft, status);
  return (
    <>
      <label className="text-sm" style={{ minWidth: 190 }}>
        <span className="field-label">Provider</span>
        <select
          className="field-input"
          value={activeProvider}
          onChange={(e) => { onChange({ provider: oneOf(AI_PROVIDERS, e.target.value), model: null, baseUrl: null }); onProviderChange(); }}
        >
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="openai">OpenAI-compatible</option>
        </select>
      </label>
      {activeProvider === "openai" && <EndpointFields status={status} draft={draft} onChange={onChange} />}
      <label className="grow text-sm" style={{ minWidth: 280 }}>
        <span className="field-label">API key</span>
        <input
          aria-label="API key"
          className="field-input"
          type="password"
          autoComplete="off"
          placeholder={keyPlaceholder(draft, status)}
          value={draft.apiKey}
          onChange={(e) => onChange({ apiKey: e.target.value })}
        />
      </label>
      <label className="text-sm" style={{ minWidth: 200 }}>
        <span className="field-label">Model{models ? ` (${models.length} available)` : ""}</span>
        <input
          aria-label="Model"
          className="field-input"
          list={models ? "ai-model-options" : undefined}
          placeholder={models ? "type to search models…" : MODEL_EXAMPLE[activeProvider]}
          value={savedUnlessSwitched(draft, status, "model")}
          onChange={(e) => onChange({ model: e.target.value })}
        />
        {models && (
          <datalist id="ai-model-options">
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </datalist>
        )}
      </label>
    </>
  );
}

export function AiPanel() {
  const toast = useToast();
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["ai-config"], queryFn: ({ signal }) => api.aiConfig(signal) });
  const status = cfg.data;
  const [draft, setDraft] = useState(UNTOUCHED);
  const patch = (p: Partial<AiDraft>) => setDraft((old) => ({ ...old, ...p }));

  const save = useMutation({
    mutationFn: () => api.setAiConfig(aiConfigInput(draft)),
    onSuccess: (s) => {
      qc.setQueryData(["ai-config"], s);
      setDraft(UNTOUCHED);
      toast.success("AI settings saved", s.configured ? "The assistant is enabled." : "No key set — AI runs in basic mode.");
    },
    onError: (e) => toast.error("Couldn’t save", (e).message),
  });
  const clearKey = useMutation({
    mutationFn: () => api.setAiConfig({ apiKey: null }),
    onSuccess: (s) => {
      qc.setQueryData(["ai-config"], s);
      toast.success("Key cleared", s.source === "env" ? "Falling back to the environment key." : "AI now runs in basic mode.");
    },
    onError: (e) => toast.error("Couldn’t clear", (e).message),
  });
  // A REAL model roundtrip through the saved config — key presence alone can't
  // catch a wrong base URL or model name (the usual OpenAI-compatible misconfigs).
  const test = useMutation({
    mutationFn: () => api.aiTest(),
    onSuccess: (r) =>
      r.ok
        ? toast.success("AI is live", `${PROVIDER_LABELS[r.provider]} answered using ${r.model}.`)
        : toast.error("AI test failed", r.message ?? "Unknown error"),
    onError: (e) => toast.error("Couldn’t check", (e).message),
  });
  // Probe the endpoint's model catalog (through the SAVED config, like Test) and
  // feed it into a datalist under the Model field — typing filters the list, so
  // an OpenRouter-scale catalog (hundreds of models) is searchable in place.
  const [models, setModels] = useState<string[] | null>(null);
  const fetchModels = useMutation({
    mutationFn: () => api.aiModels(),
    onSuccess: (r) => {
      if (r.ok) {
        setModels(r.models);
        toast.success("Models loaded", `${r.models.length} models — type in the Model field to search.`);
      } else {
        setModels(null);
        toast.error("Couldn’t list models", r.message ?? "Unknown error");
      }
    },
    onError: (e) => toast.error("Couldn’t list models", (e).message),
  });

  return (
    <PanelShell hint="Connect Anthropic (Claude) or any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq, Mistral, a local Ollama/vLLM…) so the writing assistant (SEO text, copy improvement, translation, image descriptions) uses a real model. The key is stored encrypted and never shown again; it overrides the server environment value.">
      <div className="space-y-4 p-4">
        <div className="flex items-center gap-2 text-sm">
          <span className={`h-2 w-2 rounded-full ${status?.configured ? "bg-published" : "bg-draft"}`} />
          <span className="text-muted">{aiStatusText(status)}</span>
        </div>
        <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {/* The hint lives BELOW the row: a hint inside one label of an
              items-end row makes that column taller and knocks every sibling
              (labels, inputs, buttons) out of line. */}
          <div className="flex flex-wrap items-end gap-3">
            <AiFields status={status} draft={draft} onChange={patch} models={models} onProviderChange={() => setModels(null)} />
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
            <button type="button" className="btn-subtle" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? "Testing…" : "Test"}</button>
            <button
              type="button"
              className="btn-subtle"
              disabled={fetchModels.isPending || !status?.configured}
              title={status?.configured ? "List the models the saved endpoint offers" : "Save a key first — the probe uses the saved settings"}
              onClick={() => fetchModels.mutate()}
            >
              {fetchModels.isPending ? "Fetching…" : "Fetch models"}
            </button>
            {status?.source === "db" && (
              <button type="button" className="btn-subtle" disabled={clearKey.isPending} onClick={() => clearKey.mutate()}>Clear key</button>
            )}
          </div>
          <p className="text-xs text-muted">
            {providerOf(draft, status) === "openai"
              ? "Any Chat Completions endpoint works — e.g. https://api.openai.com/v1, https://openrouter.ai/api/v1, or http://localhost:11434/v1 (Ollama). "
              : ""}
            Stored encrypted at rest. Leave the key blank to keep the current one; switching provider requires entering its key.
            {" "}Test makes one tiny model call through the saved settings.
          </p>
        </form>
      </div>
    </PanelShell>
  );
}
