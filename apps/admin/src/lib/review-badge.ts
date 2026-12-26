export type ReviewBadge = "needs-review" | "agent-edited" | null;

export function reviewBadge(
  version: { needsReview: boolean; updatedVia: "mcp" | "agent" | "web" | null },
  reviewRequired: boolean,
): ReviewBadge {
  const agentWritten = version.updatedVia === "mcp" || version.updatedVia === "agent";
  if (version.needsReview && reviewRequired) return "needs-review";
  if (agentWritten) return "agent-edited";
  return null;
}
