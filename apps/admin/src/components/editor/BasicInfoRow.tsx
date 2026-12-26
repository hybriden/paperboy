import { useNavigate } from "react-router-dom";
import type { ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { Icon } from "../../lib/icons.js";
import { TypeIcon } from "../../lib/typeIcons.js";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { PreviewTarget } from "./usePreviewTarget.js";

type Usage = NonNullable<PreviewTarget["usage"]>;

interface BasicInfoRowProps {
  form: ContentDetail;
  type: ContentTypeDef | undefined;
  patch: DocumentForm["patch"];
  canEdit: boolean;
  usage: Usage | undefined;
  onShowReferences: () => void;
}

/**
 * Basic-info row — one slim line (name + URL chip + type) so the canvas
 * and preview get the vertical space. Slug/nav settings live in the
 * URL chip's popover.
 */
export function BasicInfoRow({ form, type, patch, canEdit, usage, onShowReferences }: BasicInfoRowProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-canvas px-4 py-2">
      <input className="field-input w-auto min-w-0 max-w-sm flex-1 basis-44 py-1 font-medium" value={form.name} disabled={!canEdit}
        onChange={(e) => patch((prev) => ({ ...prev, name: e.target.value }))} aria-label="Name" />
      {form.kind === "page" ? (
        <UrlSettings form={form} patch={patch} canEdit={canEdit} />
      ) : (
        <span className="rounded bg-accent/15 px-2 py-1 text-xs font-medium text-fg">Shared block · lives in the asset pane</span>
      )}
      {form.kind === "block" && usage && <UsedOnLine usage={usage} onShowReferences={onShowReferences} />}
      <div className="ml-auto flex min-w-0 items-center gap-2 text-sm">
        <TypeIcon name={type?.icon} fallback={form.kind === "block" ? "blocks" : "file"} width={15} height={15} className="shrink-0 text-muted" />
        <span className="truncate font-medium">{type?.displayName ?? form.type}</span>
        <code className="text-xs text-muted" title={form.documentId}>{form.documentId.slice(0, 10)}…</code>
      </div>
    </div>
  );
}

function UrlSettings({ form, patch, canEdit }: { form: ContentDetail; patch: DocumentForm["patch"]; canEdit: boolean }) {
  return (
    <Popover>
      <PopoverTrigger className="btn-subtle min-w-0 max-w-[45%] gap-1.5 px-2.5 py-1 text-xs"
        aria-label={`URL settings: ${form.urlPath ?? "—"}`} title={form.urlPath ?? undefined}>
        <span className="truncate">{form.urlPath ?? "—"}</span>
        <Icon.ChevronDown width={13} height={13} className="shrink-0 text-muted" />
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-3">
        <div>
          <label className="field-label" htmlFor="pb-url-slug">Name in URL (segment)</label>
          <input id="pb-url-slug" className="field-input" value={form.slug ?? ""} disabled={!canEdit}
            onChange={(e) => patch((prev) => ({ ...prev, slug: e.target.value }))} aria-label="Slug" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.displayInNav} disabled={!canEdit} aria-label="Display in navigation"
            onChange={(e) => patch((prev) => ({ ...prev, displayInNav: e.target.checked }))} />
          <span>Display in navigation (menus)</span>
        </label>
        <div>
          <div className="mb-1 group-label">URL (from page hierarchy)</div>
          <code className="block truncate rounded bg-line/60 px-2 py-1 font-mono text-xs text-fg" title={form.urlPath ?? ""}>
            {form.urlPath ?? "—"}
          </code>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Orientation for a shared block: where does it actually appear? The
 * full list (with fields) stays in the Used on… dialog; this line
 * answers the question without a click — and names go to the page.
 */
function UsedOnLine({ usage, onShowReferences }: { usage: Usage; onShowReferences: () => void }) {
  const navigate = useNavigate();
  if (usage.length === 0) return <span className="shrink-0 text-xs text-muted">not placed on any page yet</span>;
  return (
    <span className="flex min-w-0 shrink items-center gap-1 text-xs text-muted">
      <span className="shrink-0">Used on</span>
      {usage.slice(0, 2).map((r, i) => (
        <button
          key={r.documentId}
          type="button"
          className="max-w-[140px] truncate font-medium text-accent-700 hover:underline"
          title={`Open ${r.name}`}
          onClick={() => navigate(`/edit/${r.documentId}`)}
        >
          {i > 0 && <span aria-hidden className="mr-1 text-muted">·</span>}
          {r.name}
        </button>
      ))}
      {usage.length > 2 && (
        <button type="button" className="shrink-0 text-accent-700 hover:underline" onClick={onShowReferences}>
          +{usage.length - 2} more
        </button>
      )}
    </span>
  );
}
