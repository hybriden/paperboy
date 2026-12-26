import { readFile } from "node:fs/promises";
import { createDb } from "@paperboy/db";
import { afterAll, describe, expect, it } from "vitest";
import { TEST_DB } from "./helpers.js";

describe("delivery search index is usable by the query", () => {
  const raw = createDb(TEST_DB);
  afterAll(async () => {
    await raw.sql.end();
  });

  it("stores the tsvector in a column maintained by a trigger (nothing to sync by hand)", async () => {
    const cols = (await raw.sql`
      SELECT data_type FROM information_schema.columns
      WHERE table_name = 'content_version' AND column_name = 'fts'
    `) as unknown as { data_type: string }[];
    expect(cols[0], "content_version.fts is missing — did migrations 0017/0018 run?").toBeTruthy();
    expect(cols[0].data_type).toBe("tsvector");

    const trg = (await raw.sql`
      SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger
      WHERE tgrelid = 'content_version'::regclass AND NOT tgisinternal
        AND tgname = 'content_version_fts_trg'
    `) as unknown as { tgname: string; def: string }[];
    expect(trg[0], "the fts maintenance trigger is missing").toBeTruthy();
    expect(trg[0].def).toMatch(/BEFORE INSERT OR UPDATE OF name, data/i);
  });

  it("the trigger degrades instead of failing when a document overflows the vector", async () => {
    const rows = (await raw.sql`
      WITH words AS (SELECT string_agg('zeta' || g, ' ') AS w FROM generate_series(1, 80000) g)
      INSERT INTO content_version (document_id, locale, status, is_current_published, version_number, name, data)
      SELECT 'fts-overflow-probe', 'en', 'draft', false, 1, 'Overflow probe', jsonb_build_object('seoNotes', w)
      FROM words
      RETURNING length(data::text) AS data_bytes, length(fts::text) AS fts_bytes
    `) as unknown as { data_bytes: number; fts_bytes: number }[];

    expect(rows[0].data_bytes).toBeGreaterThan(600_000);
    expect(rows[0].fts_bytes).toBeGreaterThan(0);
    expect(rows[0].fts_bytes, "vector must stay under Postgres's cap").toBeLessThan(1_048_575);

    await raw.sql`DELETE FROM content_version WHERE document_id = 'fts-overflow-probe'`;
  });

  it("indexes that column with GIN", async () => {
    const rows = (await raw.sql`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = 'content_version' AND indexname = 'content_version_fts_v2_idx'
    `) as unknown as { indexdef: string }[];
    expect(rows[0]?.indexdef ?? "").toMatch(/USING gin \(fts\)/i);
  });

  it("the predicate deliverySearch issues is index-usable", async () => {
    // Why: With the full query the planner picks another index on a small table; SET is per session, so both statements share a connection.
    const plan = await raw.sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      return (await tx`
        EXPLAIN (FORMAT JSON)
        SELECT document_id FROM content_version
        WHERE fts @@ ((websearch_to_tsquery(pb_search_config('nb'), 'laks')
                        && (to_tsquery(pb_search_config('nb'), 'røk:*') || to_tsquery('simple', 'røk:*')))
                      || websearch_to_tsquery(pb_search_config('en'), 'salmon'))
      `) as unknown as { "QUERY PLAN": unknown }[];
    });
    expect(JSON.stringify(plan)).toContain("content_version_fts_v2_idx");
  });

  it("deliverySearch matches on the stored column, not an inlined to_tsvector", async () => {
    // Why: Inlining to_tsvector again would pass every search test while re-tokenizing each row, so the source is checked.
    const src = await readFile(new URL("../../../packages/db/src/delivery.ts", import.meta.url), "utf8");
    const searchFn = src.slice(src.indexOf("export async function deliverySearch"));
    const body = searchFn
      .slice(0, searchFn.indexOf("\n}"))
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*"))
      .join("\n");
    expect(body, "the search query should match on v.fts").toContain("v.fts @@ (${sql.join(matches.map");
    expect(body, "ranking should read the stored column too").toContain("ts_rank(v.fts");
    expect(body, "an inlined to_tsvector cannot use the index").not.toContain("to_tsvector(");
  });

  it("the superseded expression index is gone (it doubled the write cost of a save)", async () => {
    const rows = (await raw.sql`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'content_version' AND indexname = 'content_version_fts_idx'
    `) as unknown as { indexname: string }[];
    expect(rows).toHaveLength(0);
  });
});
