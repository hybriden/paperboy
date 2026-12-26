import type { ContentStatus } from "@paperboy/shared";

export type ReferenceBadge = "draft" | null;

// Why: Delivery follows the locale fallback chain, so a target published in any locale can still appear and must not be badged.
export function referenceBadge(
  target: { locales: Record<string, { status: ContentStatus }> } | undefined,
): ReferenceBadge {
  const states = Object.values(target?.locales ?? {});
  if (!states.length) return null;
  return states.some((s) => s.status === "published") ? null : "draft";
}
