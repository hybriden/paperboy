import { useMemo, useState } from "react";
import { type ContentTypeDef, isFormType, type SessionUser } from "@paperboy/shared";

export const SUBMISSIONS_TAB = "Submissions";

export function usePropertyTabs(type: ContentTypeDef | undefined, user: SessionUser) {
  const canReadSubmissions = user.permissions.includes("submission.read");
  const groups = useMemo(() => {
    const gs = type ? [...new Set(type.fields.map((f) => f.group))] : ["Content"];
    return isFormType(type?.name ?? "") && canReadSubmissions ? [...new Set([...gs, SUBMISSIONS_TAB])] : gs;
  }, [type, canReadSubmissions]);
  const [chosenTab, setTab] = useState("Content");
  const tab = groups.includes(chosenTab) ? chosenTab : groups[0] ?? "Content";
  return { groups, tab, setTab };
}
