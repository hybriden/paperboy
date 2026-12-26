export type KindFilter = "all" | "page" | "block" | "part" | "global";
export const KIND_TABS: { key: KindFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "page", label: "Pages" },
  { key: "block", label: "Blocks" },
  { key: "part", label: "Parts" },
  { key: "global", label: "Globals" },
];

export function matchesKindFilter(t: { kind: string; nestedOnly?: boolean }, f: KindFilter): boolean {
  if (f === "all") return true;
  if (f === "part") return Boolean(t.nestedOnly);
  return t.kind === f && !t.nestedOnly;
}

export function kindCounts<T extends { kind: string; nestedOnly?: boolean }>(all: T[]): Record<KindFilter, number> {
  return {
    all: all.length,
    page: all.filter((t) => matchesKindFilter(t, "page")).length,
    block: all.filter((t) => matchesKindFilter(t, "block")).length,
    part: all.filter((t) => matchesKindFilter(t, "part")).length,
    global: all.filter((t) => matchesKindFilter(t, "global")).length,
  };
}
