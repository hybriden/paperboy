import type { FieldDef } from "@paperboy/shared";

function fold(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
}

export function fieldMatches(field: FieldDef, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  return fold(field.displayName ?? "").includes(q) || fold(field.name).includes(q);
}

export interface FilteredGroup {
  group: string;
  fields: FieldDef[];
}

export function filterFields(fields: FieldDef[], query: string): FilteredGroup[] {
  if (!query.trim()) return [];

  const byGroup = new Map<string, FieldDef[]>();
  for (const f of fields) {
    if (!fieldMatches(f, query)) continue;
    const key = f.group || "Content";
    const bucket = byGroup.get(key);
    if (bucket) bucket.push(f);
    else byGroup.set(key, [f]);
  }
  return [...byGroup].map(([group, matched]) => ({ group, fields: matched }));
}
