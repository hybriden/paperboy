import { type ContentDetail, type ContentTypeDef, type FieldDef, SEO_CONVENTION, SEO_FIELD_NAMES } from "@paperboy/shared";
import { docToText } from "../../lib/version-diff.js";

// The page text is harvested SCHEMA-AWARE — seoRole-tagged fields first,
// then delivery's name conventions, then every remaining text-bearing field —
// so the writing assistant reads the page the same way the delivered seo block does,
// whatever the type's fields are called. (It used to read only 'heading' +
// 'intro', which starved every other type down to just the page name.)
export function pageText(type: ContentTypeDef | undefined, current: ContentDetail | null): string {
  const d = current?.data ?? {};
  const all = (type?.fields ?? []).filter((f) => !SEO_FIELD_NAMES.has(f.name)); // never feed meta back into meta
  const textOf = (f: FieldDef): string => {
    const v = d[f.name];
    if (typeof v === "string") return v;
    if (f.type === "richtext") return docToText(v);
    return "";
  };
  const byRole = (role: "title" | "description"): FieldDef | undefined => {
    const tagged = all.find((f) => f.seoRole === role);
    if (tagged) return tagged;
    const names = SEO_CONVENTION[role] ?? [];
    return all.find((f) => names.includes(f.name.toLowerCase()));
  };
  const prioritized = [byRole("title"), byRole("description")].filter((f): f is FieldDef => Boolean(f));
  const rest = all.filter((f) => !prioritized.includes(f) && (f.type === "text" || f.type === "markdown" || f.type === "richtext"));
  const parts = [String(current?.name ?? ""), ...[...prioritized, ...rest].map(textOf)];
  return parts.filter(Boolean).join("\n").slice(0, 8000);
}

// Compact page context for AI tasks launched from the overlay — name + the
// page's short string fields, so suggestions match the page's subject/tone.
export function pageAiContext(f: ContentDetail): string {
  const bits = [`Page: ${f.name}`];
  for (const [k, v] of Object.entries(f.data ?? {})) {
    if (typeof v === "string" && v.trim() && v.length <= 500) bits.push(`${k}: ${v.trim()}`);
  }
  return bits.join("\n").slice(0, 3000);
}
