import type { ContentDetail } from "@paperboy/shared";
import { reviewBadge } from "../../lib/review-badge.js";
import type { DocumentActions } from "./useDocumentActions.js";

/**
 * Agent provenance. The actionable "Needs review" badge only shows when
 * this instance requires agent review (Settings → Agent access); otherwise an agent
 * write is surfaced as a passive "agent-edited" label.
 */
export function AgentReviewBadge({ form, reviewRequired, canEdit, approve }: { form: ContentDetail; reviewRequired: boolean; canEdit: boolean; approve: DocumentActions["approve"] }) {
  const badge = reviewBadge(form, reviewRequired);
  if (badge === "needs-review") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-draft/10 px-2.5 py-1 text-xs font-semibold text-draft" title="The working draft was written by an agent (via MCP) and the site requires human review before agents publish. Approve it or edit it to clear the flag.">
        <span aria-hidden>🤖</span> Needs review
        {canEdit && (
          <button
            type="button"
            className="ml-0.5 rounded bg-draft/15 px-1.5 py-0.5 text-[11px] font-semibold hover:bg-draft/25"
            disabled={approve.isPending}
            onClick={() => approve.mutate()}
          >
            {approve.isPending ? "Approving…" : "Approve"}
          </button>
        )}
      </span>
    );
  }
  if (badge !== "agent-edited") return null;
  return (
    <span className="text-[11px] text-muted" title="The working version was last written by an agent via MCP.">
      <span aria-hidden>🤖</span> agent-edited
    </span>
  );
}
