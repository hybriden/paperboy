import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { BUILTIN_TYPE_TEMPLATE_NAMES, type ContentTypeDef } from "@paperboy/shared";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { isRecord, parseJson } from "../../../lib/narrow.js";
import { TypeIcon } from "../../../lib/typeIcons.js";
import { useUser } from "../../../lib/user.js";
import { ContentTypeEditor } from "../../ContentTypeEditor.js";
import { Badge } from "../../ui/badge.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { useToast } from "../../ui/toast.js";
import { InstantiateDialog } from "./InstantiateDialog.js";
import { PanelShell } from "./PanelShell.js";
import { KIND_TABS, kindCounts, type KindFilter, matchesKindFilter } from "./type-kinds.js";

/* ------------------------------ Type templates ----------------------------- */
interface TemplateExport {
  templates: unknown[];
  version?: number;
}

/** An export envelope, or a bare list of templates; null when the file is neither. */
function templateExportOf(parsed: unknown): TemplateExport | null {
  const { templates, version }: Record<string, unknown> = isRecord(parsed) ? parsed : { templates: parsed };
  if (!Array.isArray(templates) || templates.length === 0) return null;
  if (version !== undefined && typeof version !== "number") return null;
  return { templates, version };
}

export function TypeTemplatesPanel() {
  const { user } = useUser();
  const canManage = user.permissions.includes("contenttype.manage");
  const qc = useQueryClient();
  const toast = useToast();
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const templates = useQuery({ queryKey: ["type-templates"], queryFn: ({ signal }) => api.typeTemplates(signal) });
  const [editor, setEditor] = useState<{ mode: "create" | "edit"; initial?: ContentTypeDef } | null>(null);
  const [inst, setInst] = useState<ContentTypeDef | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const fileRef = useRef<HTMLInputElement>(null);
  const [importResult, setImportResult] = useState<{ created: string[]; updated: string[]; skipped: { name: string; reason: string }[] } | null>(null);
  const [importedDoc, setImportedDoc] = useState<TemplateExport | null>(null);

  const deleteTpl = useMutation({
    mutationFn: (name: string) => api.deleteTypeTemplate(name),
    onSuccess: (_r, name) => {
      void qc.invalidateQueries({ queryKey: ["type-templates"] });
      toast.success("Template deleted", `“${name}” removed. Instantiated types are not affected.`);
      setDeleting(null);
    },
    onError: (e) => toast.error("Couldn’t delete template", (e).message),
  });
  const doImport = useMutation({
    mutationFn: (v: { templates: unknown[]; overwrite?: boolean; version?: number }) => api.importTypeTemplates(v),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["type-templates"] });
      setImportResult(r);
    },
    onError: (e) => toast.error("Couldn’t import templates", (e).message),
  });
  const doExport = useMutation({
    mutationFn: () => api.exportTypeTemplates(),
    onSuccess: (doc) => {
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `paperboy-type-templates-${doc.exportedAt.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Templates exported", `${doc.templates.length} templates in the download.`);
    },
    onError: (e) => toast.error("Couldn’t export templates", (e).message),
  });

  async function onImportFile(file: File | undefined) {
    if (!file) return;
    try {
      const doc = templateExportOf(parseJson(await file.text()));
      if (!doc) {
        toast.error("Not a template export", "Expected a JSON document with a “templates” array (from Export)." );
        return;
      }
      setImportedDoc(doc);
      doImport.mutate(doc);
    } catch {
      toast.error("Couldn’t read file", "The file is not valid JSON.");
    }
  }

  const all = templates.data ?? [];
  const counts = kindCounts(all);
  const shown = all.filter((t) => matchesKindFilter(t, kind));

  return (
    <PanelShell
      hint="Reusable content-type recipes. Built-in templates ship with Paperboy (read-only — duplicate one to customise it); your own are stored per instance. Instantiate one into a live type — existing types are never overwritten without an explicit confirm."
      action={
        canManage ? (
          <span className="flex items-center gap-1.5">
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="Import templates file"
              onChange={(e) => { void onImportFile(e.target.files?.[0]); e.target.value = ""; }}
            />
            <button className="btn-subtle px-2 py-1 text-xs" disabled={doImport.isPending} onClick={() => fileRef.current?.click()}>
              {doImport.isPending ? "Importing…" : "Import"}
            </button>
            <button className="btn-subtle px-2 py-1 text-xs" disabled={doExport.isPending} onClick={() => doExport.mutate()}>
              {doExport.isPending ? "Exporting…" : "Export"}
            </button>
            <button className="btn-subtle px-2 py-1 text-xs" onClick={() => setEditor({ mode: "create" })}><Icon.Plus width={14} height={14} /> New template</button>
          </span>
        ) : undefined
      }
    >
      <div className="flex gap-1 border-b border-line px-3 py-2" role="tablist" aria-label="Filter templates by kind">
        {KIND_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={kind === t.key}
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${kind === t.key ? "bg-accent/15 text-accent-700" : "text-muted hover:bg-line/60 hover:text-fg"}`}
            onClick={() => setKind(t.key)}>
            {t.label} <span className="tnum">{counts[t.key]}</span>
          </button>
        ))}
      </div>
      {templates.isLoading && <p className="p-4 text-sm text-muted">Loading…</p>}
      {!templates.isLoading && shown.length === 0 && (
        <p className="p-4 text-sm text-muted">{all.length === 0 ? "No templates." : "None of this kind."}</p>
      )}
      {shown.map((t) => {
        const builtin = BUILTIN_TYPE_TEMPLATE_NAMES.has(t.name);
        return (
          <div key={t.name} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
            <TypeIcon name={t.icon} width={16} height={16} className="shrink-0 text-muted" />
            <span className="font-medium text-fg">{t.displayName}</span>
            <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{t.name}</code>
            <span className="rounded bg-canvas px-1.5 py-0.5 text-[11px] text-muted">{t.kind}</span>
            {builtin && <Badge tone="default">built-in</Badge>}
            <span className="ml-auto flex items-center gap-3 text-xs text-muted">
              <span title="Instantiated from this template">{(types.data ?? []).some((x) => x.name === t.name) ? "type exists" : "not instantiated"}</span>
              <span className="text-line">·</span>
              <span>{t.fields.length} fields</span>
            </span>
            {canManage && (
              <>
                {builtin ? (
                  <button
                    className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10"
                    title="Built-ins are read-only — duplicate into an editable copy"
                    onClick={() => setEditor({ mode: "create", initial: { ...t, name: `${t.name}Custom`, displayName: `${t.displayName} (copy)` } })}
                  >
                    Duplicate
                  </button>
                ) : (
                  <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => setEditor({ mode: "edit", initial: t })}>Edit</button>
                )}
                <button
                  className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10"
                  title="Materialise this template into a live content type"
                  onClick={() => setInst(t)}
                >
                  Instantiate
                </button>
                {!builtin && (deleting === t.name ? (
                  <span className="flex items-center gap-2 text-xs">
                    <span className="text-danger">Delete “{t.name}”?</span>
                    <button className="btn-danger px-2 py-0.5 text-xs" disabled={deleteTpl.isPending} onClick={() => deleteTpl.mutate(t.name)}>{deleteTpl.isPending ? "Deleting…" : "Confirm"}</button>
                    <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => setDeleting(null)}>Cancel</button>
                  </span>
                ) : (
                  <button className="rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => setDeleting(t.name)}>Delete</button>
                ))}
              </>
            )}
          </div>
        );
      })}
      {editor && (
        <ContentTypeEditor
          mode={editor.mode}
          initial={editor.initial}
          allTypes={all}
          target="templates"
          open
          onOpenChange={(o) => !o && setEditor(null)}
        />
      )}
      {inst && <InstantiateDialog template={inst} allTypes={types.data ?? []} onClose={() => setInst(null)} />}
      {importResult && (
        <ImportResultDialog
          result={importResult}
          canOverwrite={Boolean(importedDoc) && importResult.skipped.some((s) => s.reason.includes("overwrite"))}
          busy={doImport.isPending}
          onOverwrite={() => { if (importedDoc) doImport.mutate({ ...importedDoc, overwrite: true }); }}
          onClose={() => { setImportResult(null); setImportedDoc(null); }}
        />
      )}
    </PanelShell>
  );
}

/** Per-template import outcome — skips carry the reason, and a one-click
 *  "overwrite existing" retry is offered when that's what blocked them. */
function ImportResultDialog({
  result, canOverwrite, busy, onOverwrite, onClose,
}: {
  result: { created: string[]; updated: string[]; skipped: { name: string; reason: string }[] };
  canOverwrite: boolean; busy: boolean; onOverwrite: () => void; onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md" title="Import result" description="What happened to each template in the file.">
        <div className="space-y-3 text-sm">
          {result.created.length > 0 && (
            <p><strong className="text-published">Created:</strong> {result.created.join(", ")}</p>
          )}
          {result.updated.length > 0 && (
            <p><strong className="text-accent-700">Updated:</strong> {result.updated.join(", ")}</p>
          )}
          {result.skipped.length > 0 && (
            <div>
              <strong className="text-muted">Skipped:</strong>
              <ul className="mt-1 space-y-1">
                {result.skipped.map((s) => (
                  <li key={s.name} className="rounded border border-line bg-canvas/60 px-2 py-1 text-xs">
                    <code className="font-mono">{s.name}</code> — <span className="text-muted">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.created.length === 0 && result.updated.length === 0 && result.skipped.length === 0 && (
            <p className="text-muted">The file contained no templates.</p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            {canOverwrite && (
              <button className="btn-subtle" disabled={busy} onClick={onOverwrite}>
                {busy ? "Importing…" : "Import again, overwriting existing"}
              </button>
            )}
            <button className="btn-primary" onClick={onClose}>Done</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
