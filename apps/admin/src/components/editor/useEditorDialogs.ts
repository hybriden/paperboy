import { useState } from "react";
import type { VersionsMode } from "./VersionsDialog.js";

export type EditorDialogState = ReturnType<typeof useEditorDialogs>;

export function useEditorDialogs() {
  const [showVersions, setShowVersions] = useState(false);
  // "review" auto-opens the diff of the published version vs the working draft;
  // "history" is the plain version list.
  const [versionsMode, setVersionsMode] = useState<VersionsMode>("history");
  const [showReferences, setShowReferences] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showBrief, setShowBrief] = useState(false);
  const openVersions = (mode: VersionsMode) => {
    setVersionsMode(mode);
    setShowVersions(true);
  };
  return { showVersions, setShowVersions, versionsMode, openVersions, showReferences, setShowReferences, showSchedule, setShowSchedule, showBrief, setShowBrief };
}
