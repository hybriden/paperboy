import { useState } from "react";
import { api, type AiTask } from "../../lib/api.js";
import { AI_OFF_HINT, useAiEnabled } from "../../lib/useAiStatus.js";
import { useToast } from "../ui/toast.js";

function parseVariants(result: string): string[] {
  // The server normalizes to a JSON array; the cleanup here is defensive.
  const cleaned = result.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let list: string[] = [];
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (Array.isArray(parsed)) list = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    list = cleaned
      .split("\n")
      .map((s) => s.replace(/^[-*\d.\s"[\]]+|[",[\]]+$/g, "").trim())
      .filter((s) => s && !s.startsWith("```"))
      .slice(0, 3);
  }
  return list.length ? list : [cleaned];
}

/**
 * The writing assistant inside the on-page overlay (text/markdown fields): quick
 * improve, a free-form instruction ("shorten to 8 words"), and TRY-ON VARIANTS
 * — hovering a suggestion live-patches it into the real page so you see it in
 * the actual design before committing; click applies it. Every apply keeps the
 * prior value one click away (Undo) — plain fields have no editor history.
 * Module-level (see Btn).
 */
export function OverlayAi({
  current,
  context,
  locale,
  onApply,
  onPreview,
}: {
  current: string;
  context: string;
  /** The locale being edited — the assistant responds in it. */
  locale: string;
  onApply: (v: string) => void;
  /** Live try-on: patch the page with v; null restores the current value. */
  onPreview: (v: string | null) => void;
}) {
  const toast = useToast();
  const [instruction, setInstruction] = useState("");
  const [variants, setVariants] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<AiTask | null>(null);
  // The value the field held before the last AI apply — one-click Undo, since
  // plain text/markdown fields (unlike TipTap) have no editor history.
  const [prev, setPrev] = useState<string | null>(null);
  // Improve/variants/rewrite all need a real model: with no provider the strip is hidden.
  const aiEnabled = useAiEnabled();

  function apply(v: string) {
    setVariants(null);
    if (v === current) return;
    setPrev(current);
    onApply(v);
  }
  function revert() {
    if (prev === null) return;
    setVariants(null);
    onApply(prev);
    setPrev(null);
  }

  async function run(task: AiTask, opts?: { instruction?: string }) {
    if (!current.trim() || busy) return;
    setBusy(task);
    try {
      const r = await api.aiAssist(task, current, { ...opts, context, targetLocale: locale });
      if (task === "variants") {
        setVariants(parseVariants(r.result));
        if (r.provider === "fallback") toast.success("Basic mode", AI_OFF_HINT);
      } else {
        apply(r.result);
        setInstruction("");
        if (r.provider === "fallback") toast.success("Basic mode", AI_OFF_HINT);
      }
    } catch (e) {
      toast.error("Writing assistant failed", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!aiEnabled) return null;

  return (
    <div className="mt-3 border-t border-line pt-2.5">
      <div className="flex items-center gap-1.5">
        <span className="group-label">Writing assistant</span>
        <button type="button" className="btn-subtle px-2 py-0.5 text-xs" disabled={!!busy || !current.trim()} onClick={() => void run("improve")}>
          {busy === "improve" ? "Improving…" : "Improve"}
        </button>
        <button type="button" className="btn-subtle px-2 py-0.5 text-xs" disabled={!!busy || !current.trim()} onClick={() => void run("variants")}>
          {busy === "variants" ? "Thinking…" : "Suggest variants"}
        </button>
        {prev !== null && (
          <button type="button" className="btn-subtle px-2 py-0.5 text-xs" disabled={!!busy} onClick={revert}>
            Undo
          </button>
        )}
      </div>
      <form
        className="mt-1.5 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (instruction.trim()) void run("rewrite", { instruction: instruction.trim() });
        }}
      >
        <input
          className="field-input min-w-0 flex-1 py-1"
          placeholder="Ask the assistant… e.g. shorten to 8 words"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          aria-label="Writing assistant instruction"
        />
        <button type="submit" className="btn-subtle px-2 py-0.5 text-xs" disabled={!!busy || !instruction.trim() || !current.trim()}>
          {busy === "rewrite" ? "…" : "Go"}
        </button>
      </form>
      {variants && (
        <ul className="m-0 mt-2 list-none space-y-1 p-0" aria-label="Suggestions — hover to try on the page">
          {variants.map((v, i) => (
            <li key={i}>
              <button
                type="button"
                className="w-full rounded border border-line px-2 py-1.5 text-left text-xs text-fg hover:border-accent hover:bg-accent/5"
                title="Hover to preview on the page · click to apply"
                onMouseEnter={() => onPreview(v)}
                onMouseLeave={() => onPreview(null)}
                onFocus={() => onPreview(v)}
                onBlur={() => onPreview(null)}
                onClick={() => apply(v)}
              >
                {v}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
