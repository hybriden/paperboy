import type { ContentDetail, FieldDef } from "@paperboy/shared";
import { applyRichTextStrings, collectRichTextStrings } from "../../lib/richtext-strings.js";

type Segment = { kind: "name"; text: string } | { kind: "text"; field: string; text: string } | { kind: "rich"; field: string; count: number };

// Collect all translatable strings — name + text/markdown fields AND the
// text inside richtext fields (an article's `body` lives there; copying it
// verbatim left the page untranslated, 2026-06-08) — and send them in ONE
// request (one call per field would trip the rate limit on a large page).
// Each segment records how many strings it owns so the batch slices back.
export function translationBatch(src: ContentDetail, fields: FieldDef[]): { segments: Segment[]; texts: string[] } {
  const segments: Segment[] = [];
  const texts: string[] = [];
  if (src.name?.trim()) {
    segments.push({ kind: "name", text: src.name });
    texts.push(src.name);
  }
  for (const f of fields) {
    const v = src.data[f.name];
    if ((f.type === "text" || f.type === "markdown") && typeof v === "string" && v.trim()) {
      segments.push({ kind: "text", field: f.name, text: v });
      texts.push(v);
    } else if (f.type === "richtext" && v && typeof v === "object") {
      const strings = collectRichTextStrings(v);
      if (strings.length) {
        segments.push({ kind: "rich", field: f.name, count: strings.length });
        texts.push(...strings);
      }
    }
  }
  return { segments, texts };
}

// Start from a verbatim copy (untranslatable fields: contentArea, refs,
// images, booleans…), then overwrite each translated segment in order.
export function translatedDraft(src: ContentDetail, fields: FieldDef[], segments: Segment[], results: string[]): { name: string; data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  for (const f of fields) if (src.data[f.name] !== undefined) data[f.name] = src.data[f.name];
  let name = src.name;
  let i = 0;
  for (const seg of segments) {
    if (seg.kind === "name") {
      name = results[i] ?? seg.text;
      i += 1;
    } else if (seg.kind === "text") {
      data[seg.field] = results[i] ?? seg.text;
      i += 1;
    } else {
      data[seg.field] = applyRichTextStrings(src.data[seg.field], results.slice(i, i + seg.count));
      i += seg.count;
    }
  }
  return { name, data };
}
