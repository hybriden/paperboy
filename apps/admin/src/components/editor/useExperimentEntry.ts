import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../lib/api.js";

export type ExperimentEntry = ReturnType<typeof useExperimentEntry>;

export function useExperimentEntry({ documentId, locale, previewable }: { documentId: string; locale: string; previewable: boolean }) {
  // A/B experiments on this page (#125), and the version the preview forces.
  // A version other than A is READ-ONLY in the preview, like a borrowed page:
  // its block indexes describe that version, not the page's area.
  const experiments = useQuery({
    queryKey: ["experiments", { documentId }],
    queryFn: ({ signal }) => api.experiments({ documentId }, signal),
    enabled: previewable,
  });
  const pageExperiments = useMemo(() => (experiments.data ?? []).filter((e) => e.locale === locale && e.status !== "ended"), [experiments.data, locale]);
  const [previewArm, setPreviewArm] = useState<{ id: number; arm: string } | null>(null);
  const forcedArm = previewArm && pageExperiments.some((e) => e.id === previewArm.id) ? previewArm : null;
  const [experimentPanel, setExperimentPanel] = useState<{ id: number | null; area: string } | null>(null);
  // Deep link from Settings → Experiments and the dashboard: /edit/:id?experiment=<id>.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedExperiment = Number(searchParams.get("experiment"));
  const linked = experiments.data?.find((x) => x.id === linkedExperiment);
  // Open the panel once per link, then drop the parameter so closing it sticks.
  const [openedLink, setOpenedLink] = useState<number | null>(null);
  if ((linked?.id ?? null) !== openedLink) {
    setOpenedLink(linked?.id ?? null);
    if (linked) setExperimentPanel({ id: linked.id, area: linked.area });
  }
  useEffect(() => {
    if (openedLink === null) return;
    setSearchParams((p) => { p.delete("experiment"); return p; }, { replace: true });
  }, [openedLink, setSearchParams]);
  return { pageExperiments, forcedArm, setPreviewArm, experimentPanel, setExperimentPanel };
}
