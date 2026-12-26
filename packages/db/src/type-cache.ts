import { type ContentTypeDef, parseStoredContentTypeDef } from "@paperboy/shared";
import { asc, inArray, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { must } from "./narrow.js";
import { contentType } from "./schema.js";

// Why: Definitions are read again when xmin moves, which also catches writes by another process; frozen because they are shared.
type ParsedTypes = Map<string, { xmin: string; def: ContentTypeDef }>;
const parsed = new WeakMap<Database, ParsedTypes>();

export interface CurrentType {
  name: string;
  kind: string;
  siteId: string | null;
  def: ContentTypeDef;
}

export function visibleIn<T extends { siteId: string | null }>(types: T[], siteId: string): T[] {
  return types.filter((t) => t.siteId === null || t.siteId === siteId);
}

export async function currentContentTypes(db: Database): Promise<CurrentType[]> {
  const cache: ParsedTypes = parsed.get(db) ?? new Map();
  parsed.set(db, cache);
  const rows = await db
    .select({ name: contentType.name, kind: contentType.kind, siteId: contentType.siteId, xmin: sql<string>`xmin::text` })
    .from(contentType)
    .orderBy(asc(contentType.name));
  const stale = rows.filter((r) => cache.get(r.name)?.xmin !== r.xmin);
  if (stale.length) {
    const defs = await db
      .select({ name: contentType.name, definition: contentType.definition })
      .from(contentType)
      .where(inArray(contentType.name, stale.map((r) => r.name)));
    const xminOf = new Map(stale.map((r) => [r.name, r.xmin]));
    for (const d of defs) cache.set(d.name, { xmin: must(xminOf.get(d.name), `xmin of content type '${d.name}'`), def: deepFreeze(parseStoredContentTypeDef(d.definition)) });
  }
  const out: CurrentType[] = [];
  for (const r of rows) {
    const hit = cache.get(r.name);
    if (hit) out.push({ name: r.name, kind: r.kind, siteId: r.siteId, def: hit.def });
  }
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}
