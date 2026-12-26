import { createDb, createContent, getAccessContext, listContentTypes } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, TEST_DB, login, setupApi } from "./helpers.js";

const POOL_MAX = 10;
const CONCURRENT = POOL_MAX + 4;

describe("concurrent createContent does not exhaust the connection pool", () => {
  let s: Suite;
  const raw = createDb(TEST_DB);

  beforeAll(async () => {
    s = await setupApi();
    await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
    await raw.sql.end();
  });

  it(`survives ${CONCURRENT} concurrent creates and still serves unrelated reads`, async () => {
    const users = (await raw.sql`SELECT id FROM users WHERE email = 'admin@paperboy.test'`) as unknown as {
      id: string;
    }[];
    const ctx = await getAccessContext(raw.db, users[0].id);

    const creates = Array.from({ length: CONCURRENT }, (_, i) =>
      createContent(raw.db, ctx, {
        type: "ArticlePage",
        parentId: null,
        locale: "en",
        name: `Pool Exhaustion ${i}`,
      }),
    );

    // Why: The read must start in the same tick as the creates; after a delay they finish first and the test proves nothing.
    const unrelatedRead = listContentTypes(raw.db, "site_default").then((t) => t.length);

    const deadline = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("createContent deadlocked the pool (no progress in 25s)")), 25_000),
    );

    const created = await Promise.race([Promise.all(creates), deadline]);
    expect(created).toHaveLength(CONCURRENT);

    const typeCount = await Promise.race([unrelatedRead, deadline]);
    expect(typeCount, "an unrelated read must still complete during concurrent creates").toBeGreaterThan(0);
  }, 40_000);

  it("every concurrent create still got a UNIQUE sibling slug", async () => {
    const rows = (await raw.sql`
      SELECT v.slug
      FROM content_version v
      JOIN content_item i ON i.document_id = v.document_id
      WHERE i.parent_id IS NULL AND v.locale = 'en' AND v.slug LIKE 'pool-exhaustion%'
    `) as unknown as { slug: string }[];
    const slugs = rows.map((r) => r.slug);
    expect(slugs.length).toBeGreaterThanOrEqual(CONCURRENT);
    expect(new Set(slugs).size, `duplicate slugs: ${slugs.join(", ")}`).toBe(slugs.length);
  });
});
