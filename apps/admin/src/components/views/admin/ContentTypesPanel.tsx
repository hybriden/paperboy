import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BUILTIN_TYPE_TEMPLATE_NAMES, type ContentTypeDef } from "@paperboy/shared";
import { api, ApiError } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { TypeIcon } from "../../../lib/typeIcons.js";
import { useUser } from "../../../lib/user.js";
import { ContentTypeEditor } from "../../ContentTypeEditor.js";
import { Badge } from "../../ui/badge.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { useToast } from "../../ui/toast.js";
import { InstantiateDialog } from "./InstantiateDialog.js";
import { PanelShell } from "./PanelShell.js";
import { KIND_TABS, kindCounts, type KindFilter, matchesKindFilter } from "./type-kinds.js";

/* ----------------------------- Content model ------------------------------ */
/** One-line usage summary: pages/globals → instances; blocks → shared + inline. */
function usageLabel(kind: string, u: { items: number; inlineIn: number } | undefined): string {
  if (!u) return "Unused";
  if (kind === "block") {
    const parts: string[] = [];
    if (u.items) parts.push(`${u.items} shared`);
    if (u.inlineIn) parts.push(`used in ${u.inlineIn} page${u.inlineIn === 1 ? "" : "s"}`);
    return parts.length ? parts.join(" · ") : "Unused";
  }
  return u.items ? `${u.items} ${u.items === 1 ? "item" : "items"}` : "Unused";
}

export function ContentTypesPanel() {
  const { user } = useUser();
  const canManage = user.permissions.includes("contenttype.manage");
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const usage = useQuery({ queryKey: ["content-types-usage"], queryFn: ({ signal }) => api.contentTypeUsage(signal) });
  const [editor, setEditor] = useState<{ mode: "create" | "edit"; initial?: ContentTypeDef } | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const [tplSource, setTplSource] = useState<ContentTypeDef | null>(null);
  const [picker, setPicker] = useState(false);
  const [useAsIs, setUseAsIs] = useState<ContentTypeDef | null>(null);

  const all = types.data ?? [];
  // Deep link from the dashboard ("content types without content"):
  // #model:TypeName opens that type's editor once the list has loaded. The
  // hash is consumed so closing the editor doesn't re-open it. Manage-gated:
  // others land on the list itself.
  // Read ONCE at mount — window.location is an external system, not a render
  // input — then consumed during render as soon as the list can satisfy it, so
  // the editor opens in the same paint as the list rather than a frame later.
  const [pendingModel, setPendingModel] = useState(() => {
    const name = /^#model:(.+)$/.exec(window.location.hash)?.[1];
    return name ? decodeURIComponent(name) : null;
  });
  if (pendingModel && types.data && canManage) {
    const t = types.data.find((x) => x.name === pendingModel);
    setPendingModel(null);
    if (t) setEditor({ mode: "edit", initial: t });
  }
  // Rewriting the hash is a browser mutation, so that half stays an effect.
  useEffect(() => {
    if (pendingModel !== null) return;
    if (window.location.hash.startsWith("#model:")) {
      history.replaceState(null, "", `${window.location.pathname}#model`);
    }
  }, [pendingModel]);

  const counts = kindCounts(all);
  const shown = all.filter((t) => matchesKindFilter(t, kind));

  return (
    <PanelShell
      hint={`The data model editors fill in. Pages, blocks and globals stand on their own; PARTS only exist inside another type (a form’s fields), so they are never offered as general blocks. Public fields are exposed by the Delivery API.${canManage ? "" : " Read-only: your role can’t change content types."}`}
      action={canManage ? <button className="btn-subtle px-2 py-1 text-xs" onClick={() => setPicker(true)}><Icon.Plus width={14} height={14} /> New content type</button> : undefined}
    >
      {/* Kind filter */}
      <div className="flex gap-1 border-b border-line px-3 py-2" role="tablist" aria-label="Filter by kind">
        {KIND_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={kind === t.key}
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${kind === t.key ? "bg-accent/15 text-accent-700" : "text-muted hover:bg-line/60 hover:text-fg"}`}
            onClick={() => setKind(t.key)}>
            {t.label} <span className="tnum">{counts[t.key]}</span>
          </button>
        ))}
      </div>

      {shown.map((t) => (
        <div key={t.name} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <TypeIcon name={t.icon} width={16} height={16} className="shrink-0 text-muted" />
          <span className="font-medium text-fg">{t.displayName}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{t.name}</code>
          <span className="rounded bg-canvas px-1.5 py-0.5 text-[11px] text-muted">{t.kind}</span>
          {t.siteId && <Badge tone="default">this site only</Badge>}
          <span className="ml-auto flex items-center gap-3 text-xs text-muted">
            <span title="How many content items use this type">{usageLabel(t.kind, usage.data?.[t.name])}</span>
            <span className="text-line">·</span>
            <span>{t.fields.length} fields</span>
          </span>
          {canManage && (
            <>
              <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => setEditor({ mode: "edit", initial: t })}>Edit</button>
              <button
                className="rounded px-2 py-0.5 text-xs text-muted hover:bg-line/60 hover:text-fg"
                title="Save as a reusable type template (from Settings → Type templates)"
                onClick={() => setTplSource(t)}
              >
                <Icon.Template width={12} height={12} className="inline align-[-1px]" /> Template
              </button>
            </>
          )}
        </div>
      ))}
      {shown.length === 0 && <p className="p-4 text-sm text-muted">{all.length === 0 ? "No content types." : "None of this kind."}</p>}
      {tplSource && <SaveTemplateDialog type={tplSource} onClose={() => setTplSource(null)} />}
      {picker && (
        <NewTypeDialog
          onBlank={() => { setPicker(false); setEditor({ mode: "create" }); }}
          onCustomize={(t) => { setPicker(false); setEditor({ mode: "create", initial: t }); }}
          onUseAsIs={(t) => { setPicker(false); setUseAsIs(t); }}
          onClose={() => setPicker(false)}
        />
      )}
      {useAsIs && <InstantiateDialog template={useAsIs} allTypes={all} onClose={() => setUseAsIs(null)} />}
      {editor && (
        <ContentTypeEditor
          mode={editor.mode}
          initial={editor.initial}
          allTypes={all}
          // Once usage has loaded, a type absent from the map has zero usage
          // (deletable). undefined only while the query is still loading.
          usage={editor.initial && usage.isSuccess ? (usage.data[editor.initial.name] ?? { items: 0, inlineIn: 0 }) : undefined}
          open
          onOpenChange={(o) => !o && setEditor(null)}
        />
      )}
    </PanelShell>
  );
}

function saveTemplateLabel(saving: boolean, overwriting: boolean): string {
  if (saving) return "Saving…";
  return overwriting ? "Update template" : "Save template";
}

/** "Save as template": copies the given live content type into the type-template
 *  collection under a (renameable) name. If that name is taken, offer to update
 *  the existing template from the type's current definition. */
function SaveTemplateDialog({ type, onClose }: { type: ContentTypeDef; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(type.name);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (over: boolean) =>
      over ? api.updateTypeTemplate(name, type) : api.createTypeTemplate(type),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["type-templates"] });
      toast.success("Template created", "“" + type.displayName + "” is now in Settings → Type templates.");
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && !confirmOverwrite) setConfirmOverwrite(true);
      else setError((e).message);
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" title={`Save “${type.displayName}” as template`} description="Templates are reusable recipes you can instantiate into types later.">
        <div className="space-y-3">
          <div>
            <label className="field-label" htmlFor="tpl-name">Template name</label>
            <input id="tpl-name" aria-label="Template name" className="field-input font-mono" value={name} onChange={(e) => { setName(e.target.value); setConfirmOverwrite(false); setError(null); }} />
          </div>
          {error && <p className="rounded border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{error}</p>}
          {confirmOverwrite && (
            <p className="rounded border border-draft/40 bg-draft/10 px-3 py-2 text-xs text-draft">
              A template named <strong>{name}</strong> already exists. Update it from this type’s current definition?
            </p>
          )}
          <div className="flex gap-2">
            <button
              className="btn-primary"
              disabled={save.isPending || !name.trim()}
              onClick={() => save.mutate(confirmOverwrite)}
            >
              {saveTemplateLabel(save.isPending, confirmOverwrite)}
            </button>
            {confirmOverwrite && <button className="btn-ghost" onClick={() => setConfirmOverwrite(false)}>Keep old template</button>}
            <button className="btn-ghost ml-auto" onClick={onClose}>Cancel</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "New content type" picker: start blank, or start from a template — either
 *  customised in the editor first, or created exactly as the recipe stands. */
function NewTypeDialog({
  onBlank, onCustomize, onUseAsIs, onClose,
}: {
  onBlank: () => void;
  onCustomize: (t: ContentTypeDef) => void;
  onUseAsIs: (t: ContentTypeDef) => void;
  onClose: () => void;
}) {
  const templates = useQuery({ queryKey: ["type-templates"], queryFn: ({ signal }) => api.typeTemplates(signal) });
  const groups: { key: ContentTypeDef["kind"]; label: string }[] = [
    { key: "page", label: "Pages" },
    { key: "block", label: "Blocks" },
    { key: "global", label: "Globals" },
  ];
  const all = templates.data ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="New content type"
        description="Start from a template — use it as-is or customize it first — or start blank."
        className="w-[min(720px,94vw)]"
      >
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1">
          <button
            className="flex items-center gap-3 rounded-(--radius) border border-dashed border-line px-4 py-3 text-left text-sm hover:border-accent hover:bg-accent/5"
            onClick={onBlank}
          >
            <Icon.Plus width={16} height={16} className="shrink-0 text-muted" />
            <span>
              <span className="block font-medium text-fg">Start blank</span>
              <span className="block text-xs text-muted">Define every field yourself.</span>
            </span>
          </button>
          {templates.isLoading && <p className="text-sm text-muted" aria-busy="true">Loading templates…</p>}
          {groups.map(({ key, label }) => {
            const list = all.filter((t) => t.kind === key);
            if (list.length === 0) return null;
            return (
              <div key={key}>
                <h4 className="mb-1.5 pane-title">{label}</h4>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {list.map((t) => (
                    <div key={t.name} className="flex flex-col gap-1.5 rounded-(--radius) border border-line bg-canvas/60 p-3">
                      <div className="flex items-center gap-2">
                        <TypeIcon name={t.icon} width={16} height={16} className="shrink-0 text-muted" />
                        <span className="truncate text-sm font-medium text-fg">{t.displayName}</span>
                        {BUILTIN_TYPE_TEMPLATE_NAMES.has(t.name) && <Badge tone="default">built-in</Badge>}
                      </div>
                      <p className="min-h-8 text-xs text-muted">{t.description || `${t.fields.length} fields.`}</p>
                      <div className="mt-auto flex items-center gap-2">
                        <code className="mr-auto rounded bg-line/70 px-1 font-mono text-[11px] text-muted">{t.name}</code>
                        <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => onCustomize(t)}>Customize</button>
                        <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => onUseAsIs(t)}>Use as-is</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
