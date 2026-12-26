import { createDb } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, TEST_DB, authHeaders, login, setupApi } from "./helpers.js";

describe("multisite — duplicate and move stay inside the active site", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  let brandId: string;
  const raw = createDb(TEST_DB);

  const siteHeaders = (ctx: Awaited<ReturnType<typeof login>>, siteId: string) => ({
    ...authHeaders(ctx),
    "x-paperboy-site": siteId,
  });

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/sites",
      headers: authHeaders(admin),
      payload: { slug: "brand-write", name: "Brand Write", defaultLocale: "en" },
    });
    expect(created.statusCode, created.body).toBe(200);
    brandId = created.json().id as string;
    expect(brandId).toBeTruthy();
  });

  afterAll(async () => {
    await s.app.close();
    await raw.sql.end();
  });

  async function createRoot(siteId: string, name: string): Promise<string> {
    const r = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: siteHeaders(admin, siteId),
      payload: { type: "ArticlePage", parentId: null, locale: "en", name },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().documentId as string;
  }

  it("duplicating a page in a non-default site keeps the copy in THAT site", async () => {
    const original = await createRoot(brandId, "Brand Original");

    const dup = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${original}/duplicate?locale=en`,
      headers: siteHeaders(admin, brandId),
    });
    expect(dup.statusCode, dup.body).toBe(200);
    const copyId = dup.json().documentId as string;

    const rows = (await raw.sql`
      SELECT site_id FROM content_item WHERE document_id = ${copyId}
    `) as unknown as { site_id: string }[];
    expect(rows[0]?.site_id).toBe(brandId);
  });

  it("the duplicate is reachable in its own site's tree and absent from the Default site's", async () => {
    const original = await createRoot(brandId, "Brand Reachable");
    const dup = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${original}/duplicate?locale=en`,
      headers: siteHeaders(admin, brandId),
    });
    expect(dup.statusCode, dup.body).toBe(200);
    const copyId = dup.json().documentId as string;

    const inBrand = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${copyId}?locale=en`,
      headers: siteHeaders(admin, brandId),
    });
    expect(inBrand.statusCode).toBe(200);

    const inDefault = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${copyId}?locale=en`,
      headers: siteHeaders(admin, "site_default"),
    });
    expect(inDefault.statusCode).toBe(404);
  });

  it("reordering a root in one site does NOT renumber another site's roots", async () => {
    const a = await createRoot(brandId, "Brand Root A");
    const b = await createRoot(brandId, "Brand Root B");

    const defaultOrderBefore = (await raw.sql`
      SELECT document_id, sort_index FROM content_item
      WHERE site_id = 'site_default' AND parent_id IS NULL AND deleted_at IS NULL
      ORDER BY sort_index, id
    `) as unknown as { document_id: string; sort_index: number }[];

    const moved = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${b}/move`,
      headers: siteHeaders(admin, brandId),
      payload: { parentId: null, beforeId: a },
    });
    expect(moved.statusCode, moved.body).toBe(200);

    const defaultOrderAfter = (await raw.sql`
      SELECT document_id, sort_index FROM content_item
      WHERE site_id = 'site_default' AND parent_id IS NULL AND deleted_at IS NULL
      ORDER BY sort_index, id
    `) as unknown as { document_id: string; sort_index: number }[];

    expect(defaultOrderAfter).toEqual(defaultOrderBefore);

    const brandOrder = (await raw.sql`
      SELECT document_id FROM content_item
      WHERE site_id = ${brandId} AND parent_id IS NULL AND deleted_at IS NULL
      ORDER BY sort_index, id
    `) as unknown as { document_id: string }[];
    const ids = brandOrder.map((r) => r.document_id);
    expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
  });

  it("a move cannot use another site's page as the before/after anchor", async () => {
    const brandRoot = await createRoot(brandId, "Brand Anchor Target");
    const defaultRoot = await createRoot("site_default", "Default Anchor");

    const moved = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${brandRoot}/move`,
      headers: siteHeaders(admin, brandId),
      payload: { parentId: null, beforeId: defaultRoot },
    });
    expect(moved.statusCode, moved.body).toBe(200);

    const stillDefault = (await raw.sql`
      SELECT site_id FROM content_item WHERE document_id = ${defaultRoot}
    `) as unknown as { site_id: string }[];
    expect(stillDefault[0]?.site_id).toBe("site_default");
  });
});
