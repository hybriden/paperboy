import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type AgentEvent, api } from "../lib/api.js";
import { editPath } from "../lib/edit-path.js";
import { Icon } from "../lib/icons.js";
import { errorMessage } from "../lib/narrow.js";
import { TypeIcon } from "../lib/typeIcons.js";
import { Badge } from "./ui/badge.js";
import { Dialog, DialogContent } from "./ui/dialog.js";

type Phase = "idle" | "running" | "done" | "error";

interface ActivityRow {
  id: number;
  kind: "status" | "tool";
  text: string;
  state: "running" | "ok" | "failed";
}

function RowMark({ row }: { row: ActivityRow }) {
  if (row.kind === "status") return "·";
  if (row.state === "running") return <span className="inline-block animate-pulse">…</span>;
  return row.state === "ok" ? "✓" : "✗";
}

/**
 * "Build from brief" — the in-product content agent. The server runs a
 * tool-use loop AS this user (drafts only; it has no publish/delete tools)
 * and streams every action here as it happens. Review the drafts in the
 * tree/preview, then publish like any other change.
 */
export function BuildFromBriefDialog({
  parentId,
  parentName,
  locale,
  open,
  onOpenChange,
}: {
  /** The currently open page — offered as the default parent. */
  parentId: string | null;
  parentName: string | null;
  locale: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [brief, setBrief] = useState("");
  const [target, setTarget] = useState<"here" | "root">(parentId ? "here" : "root");
  const [phase, setPhase] = useState<Phase>("idle");
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [created, setCreated] = useState<Array<{ documentId: string; name: string; type: string }>>([]);
  const [touched, setTouched] = useState<Array<{ documentId: string; name: string; locale: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const rowId = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  const pushRow = (kind: ActivityRow["kind"], text: string, state: ActivityRow["state"]) => {
    const id = ++rowId.current; // allocate outside the updater — it may run twice
    setRows((prev) => [...prev, { id, kind, text, state }]);
    // Keep the newest activity visible.
    requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
  };

  const onEvent = (ev: AgentEvent) => {
    if (ev.type === "status" && ev.text) pushRow("status", ev.text, "ok");
    else if (ev.type === "tool" && ev.text) pushRow("tool", ev.text, "running");
    else if (ev.type === "tool_done") {
      setRows((prev) => {
        const last = [...prev].reverse().find((r) => r.kind === "tool" && r.state === "running");
        return prev.map((r) => (r === last ? { ...r, state: ev.ok ? "ok" : "failed", text: ev.ok ? r.text : `${r.text} — ${ev.text ?? "failed"}` } : r));
      });
    } else if (ev.type === "done") {
      setCreated(ev.created ?? []);
      setTouched(ev.touched ?? []);
      setPhase("done");
    } else if (ev.type === "error") {
      if (ev.created?.length) setCreated(ev.created);
      if (ev.touched?.length) setTouched(ev.touched);
      setError(ev.text ?? "Agent failed");
      setPhase("error");
    }
  };

  async function start() {
    setPhase("running");
    setRows([]);
    setCreated([]);
    setTouched([]);
    setError(null);
    try {
      await api.aiAgent({ brief, parentId: target === "here" ? parentId : null, locale }, onEvent);
      // Stream ended without a done/error event (connection drop) — surface it.
      setPhase((p) => (p === "running" ? "error" : p));
      setError((e) => e ?? null);
    } catch (e) {
      setError(errorMessage(e));
      setPhase("error");
    } finally {
      // New drafts exist regardless of how the run ended.
      void qc.invalidateQueries({ queryKey: ["tree", "root"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
    }
  }

  const running = phase === "running";

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent
        title="Build from brief"
        description="Describe what to create. The agent works in drafts only, as you — review in the preview, then publish."
        className="w-[min(620px,94vw)]"
      >
        {phase === "idle" && (
          <div className="space-y-3">
            <textarea
              className="field-input min-h-[120px] resize-y"
              placeholder={`e.g. "A 'Spring Launch' landing page with a hero, plus a news section: a list page with three short articles about the launch."`}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              aria-label="Brief"
            />
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-2">
                <span className="text-muted">Create under</span>
                <select className="field-input w-auto py-1" value={target} onChange={(e) => setTarget(e.target.value === "here" ? "here" : "root")} aria-label="Parent page">
                  {parentId && <option value="here">{parentName ?? "This page"}</option>}
                  <option value="root">Site root</option>
                </select>
              </label>
              <span className="text-muted">Language: <strong className="text-fg">{locale.toUpperCase()}</strong></span>
              <button className="btn-primary ml-auto" disabled={brief.trim().length < 10} onClick={() => void start()}>
                Build drafts
              </button>
            </div>
          </div>
        )}

        {phase !== "idle" && (
          <div className="space-y-3">
            <div ref={listRef} className="max-h-[42vh] space-y-1 overflow-y-auto rounded-(--radius) border border-line bg-canvas/60 p-2.5">
              {rows.map((r) => (
                <div key={r.id} className={`flex items-start gap-2 text-sm ${r.kind === "status" ? "text-muted" : "text-fg"}`}>
                  <span className="mt-0.5 w-4 shrink-0 text-center" aria-hidden>
                    <RowMark row={r} />
                  </span>
                  <span className={r.state === "failed" ? "text-danger" : ""}>{r.text}</span>
                </div>
              ))}
              {running && rows.length === 0 && <p className="text-sm text-muted">Starting…</p>}
            </div>

            {error && <p className="text-sm text-danger">{error}</p>}

            {created.length > 0 && (
              <div>
                <div className="mb-1 group-label">Drafts created</div>
                <ul className="space-y-1">
                  {created.map((c) => (
                    <li key={c.documentId}>
                      <button
                        className="flex w-full items-center gap-2 rounded-(--radius) border border-line px-2.5 py-1.5 text-left text-sm hover:bg-line/40"
                        onClick={() => {
                          onOpenChange(false);
                          void navigate(editPath(c.documentId, locale));
                        }}
                      >
                        <TypeIcon name={undefined} fallback="file" width={15} height={15} className="shrink-0 text-muted" />
                        <span className="font-medium">{c.name}</span>
                        <span className="text-xs text-muted">{c.type}</span>
                        <Badge tone="caution" className="ml-auto">Draft</Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {touched.length > 0 && (
              <div>
                <div className="mb-1 group-label">Existing content edited</div>
                <ul className="space-y-1">
                  {touched.map((t) => (
                    <li key={`${t.documentId}:${t.locale}`}>
                      <button
                        className="flex w-full items-center gap-2 rounded-(--radius) border border-line px-2.5 py-1.5 text-left text-sm hover:bg-line/40"
                        onClick={() => {
                          onOpenChange(false);
                          void navigate(editPath(t.documentId, t.locale));
                        }}
                      >
                        <TypeIcon name={undefined} fallback="file" width={15} height={15} className="shrink-0 text-muted" />
                        <span className="font-medium">{t.name}</span>
                        <span className="font-mono text-xs text-muted">{t.locale}</span>
                        <Badge tone="caution" className="ml-auto">Review</Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              {!running && (
                <button className="btn-subtle" onClick={() => { setPhase("idle"); setRows([]); }}>
                  <Icon.Plus width={14} height={14} /> New brief
                </button>
              )}
              <button className="btn-subtle" disabled={running} onClick={() => onOpenChange(false)}>
                {running ? "Working…" : "Close"}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
