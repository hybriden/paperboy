import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { ContentTypeDef } from "@paperboy/shared";
import { api, ApiError } from "../../../lib/api.js";
import { Dialog, DialogContent } from "../../ui/dialog.js";
import { Switch } from "../../ui/switch.js";
import { useToast } from "../../ui/toast.js";

function instantiateLabel(working: boolean, overwrite: boolean): string {
  if (working) return "Working…";
  return overwrite ? "Overwrite type" : "Instantiate";
}

/** Instantiate a template into a live content type. Self-contained: owns the
 *  mutation (used from both the templates panel and the new-type gallery),
 *  the explicit-overwrite confirm, and the "also create its blocks" option. */
export function InstantiateDialog({ template, allTypes, onClose }: { template: ContentTypeDef; allTypes: ContentTypeDef[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asName, setAsName] = useState(template.name);
  const [overwrite, setOverwrite] = useState(false);
  // Block types this template's content areas reference but that don't exist
  // yet — the withBlocks option exists exactly for these.
  const missingBlocks = useMemo(() => {
    const referenced = new Set<string>();
    for (const f of template.fields) {
      if (f.type === "contentArea") for (const b of f.allowedBlocks) referenced.add(b);
    }
    return [...referenced].filter((n) => !allTypes.some((t) => t.name === n));
  }, [template, allTypes]);
  const [withBlocks, setWithBlocks] = useState(true);

  const instantiate = useMutation({
    mutationFn: () =>
      api.instantiateTypeTemplate(template.name, {
        asName: asName !== template.name ? asName : undefined,
        updateExisting: overwrite,
        withBlocks: missingBlocks.length > 0 && withBlocks,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["content-types"] });
      void qc.invalidateQueries({ queryKey: ["content-types-usage"] });
      const blocks = res.blocks?.created.length ? ` Also created: ${res.blocks.created.join(", ")}.` : "";
      toast.success(res.action === "created" ? "Type created from template" : "Type updated from template", `“${res.name}”.${blocks}`);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && !overwrite) setOverwrite(true);
      else toast.error("Couldn’t instantiate", (e).message);
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" title={`Instantiate “${template.displayName}”`} description="Creates a live content type from this template.">
        <div className="space-y-3">
          <div>
            <label className="field-label" htmlFor="inst-name">Type name</label>
            <input id="inst-name" aria-label="Type name" className="field-input font-mono" value={asName}
              onChange={(e) => { setAsName(e.target.value); setOverwrite(false); }} />
            <p className="mt-1 text-[11px] text-muted">Defaults to the template’s own name. Use a different name to create a variant.</p>
          </div>
          {missingBlocks.length > 0 && (
            <Switch
              checked={withBlocks}
              onCheckedChange={setWithBlocks}
              label={`Also create the ${missingBlocks.length === 1 ? "block type" : `${missingBlocks.length} block types`} it uses (${missingBlocks.join(", ")})`}
            />
          )}
          {overwrite && (
            <p className="rounded border border-draft/40 bg-draft/10 px-3 py-2 text-xs text-draft" role="alert">
              Type <strong>{asName}</strong> already exists. Overwrite it from this template? Its kind must match and
              existing content rows are kept (fields are re-shaped, not migrated).
            </p>
          )}
          <div className="flex gap-2">
            <button className="btn-primary" disabled={instantiate.isPending || !asName.trim()} onClick={() => instantiate.mutate()}>
              {instantiateLabel(instantiate.isPending, overwrite)}
            </button>
            {overwrite && <button className="btn-ghost" onClick={() => setOverwrite(false)}>Cancel</button>}
            <button className="btn-ghost ml-auto" onClick={onClose}>Close</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
