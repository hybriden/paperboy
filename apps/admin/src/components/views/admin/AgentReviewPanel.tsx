import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/** Agent-review gate: agent drafts must be human-approved before an AGENT may publish them. Instance-wide. */
export function AgentReviewPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const review = useQuery({ queryKey: ["agent-review"], queryFn: ({ signal }) => api.agentReview(signal) });
  const toggleReview = useMutation({
    mutationFn: (required: boolean) => api.setAgentReview(required),
    onSuccess: (r) => {
      qc.setQueryData(["agent-review"], r);
      toast.success(r.required ? "Agent review required" : "Agent review optional", r.required ? "Agents can no longer publish their own unreviewed drafts." : "Agents may publish their own drafts again.");
    },
    onError: (e) => toast.error("Couldn’t save", (e).message),
  });

  return (
    <PanelShell title="Agent review">
      <label htmlFor="agent-review-toggle" className="flex items-start gap-2.5 px-4 py-3 text-sm">
        <input
          id="agent-review-toggle"
          aria-label="Require human review before agents publish"
          type="checkbox"
          className="mt-0.5"
          // FAILS CLOSED. `?? false` rendered an UNCHECKED, ENABLED box whenever
          // the query hadn't resolved or had failed — so a safety gate that was ON
          // looked OFF, and toggling it then WROTE that false value. Unknown state
          // must not be presented as "off", and must not be writable.
          checked={review.data?.required ?? true}
          disabled={toggleReview.isPending || review.isLoading || review.isError || review.data === undefined}
          onChange={(e) => toggleReview.mutate(e.target.checked)}
        />
        <span>
          <span className="font-medium text-fg">Require human review before agents publish</span>
          <span className="mt-0.5 block text-xs text-muted">
            Drafts written via MCP carry a 🤖 needs-review flag. With this on, an agent can’t publish its own
            unreviewed draft — a human approves it in the editor (or simply edits it) first. Human publishing is never gated.
          </span>
          {review.isError && (
            <span className="mt-1 block text-xs text-danger">
              Couldn’t read the current setting, so it’s shown as on and locked. Reload to try again.
            </span>
          )}
        </span>
      </label>
    </PanelShell>
  );
}
