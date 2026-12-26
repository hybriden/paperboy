import type { FieldDef } from "@paperboy/shared";
import { experimentBadge, experimentFor } from "../../lib/experiments.js";
import { Badge } from "../ui/badge.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";

// A content area's experiment entry: its badge when one exists, else the
// "A/B test this area" action for whoever may prepare one.
export function ExperimentAreaAction({ field: f, locale, experiments, canEdit }: { field: FieldDef; locale: string; experiments: ExperimentEntry; canEdit: boolean }) {
  const { pageExperiments, setExperimentPanel } = experiments;
    const e = experimentFor(pageExperiments, f.name, locale);
    if (e) {
      return (
        <button type="button" className="ml-auto rounded-full" title="Open the experiment" onClick={() => setExperimentPanel({ id: e.id, area: f.name })}>
          <Badge tone={e.status === "running" ? "primary" : "caution"}>{experimentBadge(e)}</Badge>
        </button>
      );
    }
    if (!canEdit) return null;
    return (
      <button type="button" className="btn-subtle ml-auto px-2 py-0.5 text-xs" onClick={() => setExperimentPanel({ id: null, area: f.name })}>
        A/B test this area
      </button>
    );
}
