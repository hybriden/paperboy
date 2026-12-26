import { useMemo, useState } from "react";
import { type ContentTypeDef, isFormType, type SessionUser } from "@paperboy/shared";

/**
 * Pseudo property-group: the answers a Form block has collected.
 *
 * Submissions are visitor data, not properties of the block, but they ride the
 * same tab strip on purpose — a Form is a `block`-kind document, so an editor
 * looking for "where did the replies go?" opens the form itself. A separate
 * screen would mean finding the form twice. the Forms page (/submissions) is the
 * cross-form entry point for the same panel.
 */
export const SUBMISSIONS_TAB = "Submissions";

export function usePropertyTabs(type: ContentTypeDef | undefined, user: SessionUser) {
  // Reading submissions is its own permission (they are visitor personal data),
  // so the tab is offered only to a session that holds it. The panel still
  // handles a 403 — a role can change under an open session.
  const canReadSubmissions = user.permissions.includes("submission.read");
  const groups = useMemo(() => {
    const gs = type ? [...new Set(type.fields.map((f) => f.group))] : ["Content"];
    return isFormType(type?.name ?? "") && canReadSubmissions ? [...new Set([...gs, SUBMISSIONS_TAB])] : gs;
  }, [type, canReadSubmissions]);
  const [chosenTab, setTab] = useState("Content");
  // Default the open tab to the type's FIRST group (not a hardcoded "Content"
  // that some types — e.g. the Frontpage — don't have, which showed an empty tab).
  const tab = groups.includes(chosenTab) ? chosenTab : groups[0] ?? "Content";
  return { groups, tab, setTab };
}
