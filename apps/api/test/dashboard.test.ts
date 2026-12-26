import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@paperboy/db";
import { type Suite, TEST_DB, authHeaders, login, setupApi } from "./helpers.js";

describe("dashboard aggregate", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  let ed: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  const dash = (headers: Record<string, string>) => s.app.inject({ method: "GET", url: "/api/v1/manage/dashboard", headers });

  it("requires authentication", async () => {
    const r = await s.app.inject({ method: "GET", url: "/api/v1/manage/dashboard" });
    expect(r.statusCode).toBe(401);
  });

  it("lists work-in-progress drafts: brand-new docs as 'new', edited published docs as 'updated'", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "WIP Article" },
    });
    expect(created.statusCode, created.body).toBe(200);
    const freshId = created.json().documentId as string;

    const home = (await s.app.inject({ method: "GET", url: "/api/v1/manage/content/tree", headers: authHeaders(ed) }))
      .json()
      .find((n: { name: string }) => n.name === "Home");
    expect(home).toBeTruthy();
    const put = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${home.documentId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Welcome (edited)" } },
    });
    expect(put.statusCode, put.body).toBe(200);

    const r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    const wip = r.json().wip as Array<{ documentId: string; name: string; locale: string; change: string }>;
    const fresh = wip.find((w) => w.documentId === freshId);
    expect(fresh).toMatchObject({ name: "WIP Article", locale: "en", change: "new" });
    const homeWip = wip.find((w) => w.documentId === home.documentId);
    expect(homeWip).toMatchObject({ change: "updated" });
  });

  it("lists the scheduled publish queue (timed go-live and expiry)", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Scheduled Article" },
    });
    expect(created.statusCode, created.body).toBe(200);
    const docId = created.json().documentId as string;
    const filled = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${docId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Scheduled Article" } },
    });
    expect(filled.statusCode, filled.body).toBe(200);
    const publishAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const sched = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${docId}/schedule?locale=en`,
      headers: authHeaders(ed),
      payload: { publishAt, expireAt: null },
    });
    expect(sched.statusCode, sched.body).toBe(200);

    const r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    const scheduled = r.json().scheduled as Array<{ documentId: string; action: string; at: string }>;
    const entry = scheduled.find((x) => x.documentId === docId && x.action === "publish");
    expect(entry).toBeTruthy();
    expect(new Date(entry!.at).getTime()).toBe(new Date(publishAt).getTime());
  });

  it("reports translation coverage per enabled locale, with the missing pages listed (actionable)", async () => {
    const r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    const translation = r.json().translation as Array<{
      locale: string;
      displayName: string;
      missing: number;
      pages: { documentId: string; name: string }[];
    }>;
    const nb = translation.find((t) => t.locale === "nb");
    expect(nb).toBeTruthy();
    expect(nb!.missing).toBeGreaterThan(0);
    expect(nb!.pages.length).toBeGreaterThan(0);
    expect(nb!.pages.length).toBeLessThanOrEqual(10);
    expect(nb!.pages.some((p) => p.name === "Blog")).toBe(true);
    const en = translation.find((t) => t.locale === "en");
    expect(en?.missing ?? 0).toBe(0);
    expect(en?.pages).toEqual([]);
  });

  it("housekeeping: trash count moves with deletes; unused shared blocks are counted; webhook health is admin-only", async () => {
    const blk = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "CardBlock", kind: "block", locale: "en", name: "Orphan Block" },
    });
    expect(blk.statusCode, blk.body).toBe(200);

    const doc = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Trashed Article" },
    });
    const del = await s.app.inject({ method: "DELETE", url: `/api/v1/manage/content/${doc.json().documentId}`, headers: authHeaders(ed) });
    expect(del.statusCode, del.body).toBe(200);

    const r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    const hk = r.json().housekeeping as {
      trash: number;
      unusedBlocks: number;
      emptyTypes: number;
      missingAlt: number;
      failingWebhooks: number | null;
    };
    expect(hk.missingAlt).toBeGreaterThanOrEqual(0);
    expect(hk.trash).toBeGreaterThanOrEqual(1);
    expect(hk.unusedBlocks).toBe(1);
    expect(hk.emptyTypes).toBeGreaterThanOrEqual(0);
    expect(hk.failingWebhooks).toBeNull();

    const ra = await dash(authHeaders(admin));
    expect((ra.json().housekeeping as { failingWebhooks: number | null }).failingWebhooks).toBe(0);
  });

  it("lists the unused blocks and empty types THEMSELVES so housekeeping is actionable", async () => {
    const ct = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content-types",
      headers: authHeaders(admin),
      payload: { name: "DashEmptyType", displayName: "Dash Empty Type", kind: "page", description: "", icon: "file", fields: [] },
    });
    expect(ct.statusCode, ct.body).toBe(200);

    const r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json();

    const blocks = body.unusedBlocksList as Array<{ documentId: string; name: string; type: string }>;
    const orphan = blocks.find((b) => b.name === "Orphan Block");
    expect(orphan).toBeTruthy();
    expect(orphan!.type).toBe("CardBlock");
    expect(orphan!.documentId).toBeTruthy();
    expect(blocks.length).toBeLessThanOrEqual(10);

    const types = body.emptyTypesList as Array<{ name: string; displayName: string; kind: string }>;
    expect(types.some((t) => t.name === "DashEmptyType" && t.displayName === "Dash Empty Type" && t.kind === "page")).toBe(true);
    expect(types.length).toBeLessThanOrEqual(10);
    expect(body.housekeeping.emptyTypes).toBeGreaterThanOrEqual(1);
  });

  it("lists the images missing alt text so the gap is fixable from the dashboard", async () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    const boundary = "----paperboydash1234567890";
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="no-alt.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/assets",
      headers: { ...authHeaders(ed), "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(up.statusCode, up.body).toBe(200);
    const assetId = up.json().documentId as string;

    let r = await dash(authHeaders(ed));
    expect(r.statusCode, r.body).toBe(200);
    let gaps = r.json().imagesMissingAlt as Array<{ documentId: string; url: string; filename: string }>;
    const entry = gaps.find((g) => g.documentId === assetId);
    expect(entry).toBeTruthy();
    expect(entry!.url).toContain("/media/");
    expect(entry!.filename).toBe("no-alt.png");
    expect(r.json().housekeeping.missingAlt).toBeGreaterThanOrEqual(1);

    const fix = await s.app.inject({ method: "PUT", url: `/api/v1/manage/assets/${assetId}`, headers: authHeaders(ed), payload: { alt: "A described image" } });
    expect(fix.statusCode, fix.body).toBe(200);
    r = await dash(authHeaders(ed));
    gaps = r.json().imagesMissingAlt as Array<{ documentId: string }>;
    expect(gaps.find((g) => g.documentId === assetId)).toBeUndefined();
  });

  it("is partitioned by the active site — a fresh site sees an empty dashboard", async () => {
    const site = (
      await s.app.inject({ method: "POST", url: "/api/v1/manage/sites", headers: authHeaders(admin), payload: { slug: "dash-x", name: "Dash X", defaultLocale: "en" } })
    ).json();
    const r = await dash({ ...authHeaders(admin), "x-paperboy-site": site.id });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json();
    expect(body.wip).toEqual([]);
    expect(body.scheduled).toEqual([]);
    expect(body.housekeeping.trash).toBe(0);
    expect(body.housekeeping.unusedBlocks).toBe(0);
  });

  it("counts failing webhooks of the active site only", async () => {
    const raw = createDb(TEST_DB, { max: 1 });
    try {
      const site = await s.app.inject({ method: "POST", url: "/api/v1/manage/sites", headers: authHeaders(admin), payload: { slug: "hooks-b", name: "Hooks B", defaultLocale: "en" } });
      const bId = site.json().id as string;
      await raw.sql`INSERT INTO webhook (site_id, name, url, secret, last_status, last_at) VALUES (${bId}, 'B hook', 'https://b.example/hook', 'x', 500, now())`;
      const failing = async (siteId: string) =>
        ((await dash({ ...authHeaders(admin), "x-paperboy-site": siteId })).json().housekeeping as { failingWebhooks: number | null }).failingWebhooks;
      expect(await failing("site_default")).toBe(0);
      expect(await failing(bId)).toBe(1);
    } finally {
      await raw.sql.end();
    }
  });
});
