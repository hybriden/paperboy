import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("Route gaps — admin CRUD edges", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  const savedPrivateFlag = process.env.PAPERBOY_WEBHOOK_ALLOW_PRIVATE;
  beforeAll(async () => {
    process.env.PAPERBOY_WEBHOOK_ALLOW_PRIVATE = "true";
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
    if (savedPrivateFlag === undefined) delete process.env.PAPERBOY_WEBHOOK_ALLOW_PRIVATE;
    else process.env.PAPERBOY_WEBHOOK_ALLOW_PRIVATE = savedPrivateFlag;
  });

  it("delivery keys: NO destructive DELETE route exists — only revoke (DELETE → 404)", async () => {
    const create = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/delivery-keys",
      headers: authHeaders(admin),
      payload: { name: "gap key", type: "public" },
    });
    expect(create.statusCode).toBe(200);
    expect(typeof create.json().key).toBe("string");

    const list = await s.app.inject({ method: "GET", url: "/api/v1/manage/delivery-keys", headers: { cookie: admin.cookie } });
    const row = list.json<Array<{ id: number; name: string; revokedAt: string | null }>>().find((r) => r.name === "gap key")!;
    expect(row).toBeTruthy();

    const del = await s.app.inject({ method: "DELETE", url: `/api/v1/manage/delivery-keys/${row.id}`, headers: authHeaders(admin) });
    expect(del.statusCode).toBe(404);

    const revoke = await s.app.inject({ method: "POST", url: `/api/v1/manage/delivery-keys/${row.id}/revoke`, headers: authHeaders(admin) });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json()).toEqual({ ok: true });

    const list2 = await s.app.inject({ method: "GET", url: "/api/v1/manage/delivery-keys", headers: { cookie: admin.cookie } });
    const row2 = list2.json<Array<{ id: number; revokedAt: string | null }>>().find((r) => r.id === row.id)!;
    expect(row2.revokedAt).not.toBeNull();
  });

  it("POST /site/preview-url saves a valid http(s) URL (trailing slash trimmed) and GET /site reflects it", async () => {
    const ok = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/site/preview-url",
      headers: authHeaders(admin),
      payload: { url: "https://preview.example.com/" },
    });
    expect(ok.statusCode).toBe(200);

    const site = await s.app.inject({ method: "GET", url: "/api/v1/manage/site", headers: { cookie: admin.cookie } });
    expect(site.statusCode).toBe(200);
    expect(site.json().previewBaseUrl).toBe("https://preview.example.com");
  });

  it("POST /site/preview-url rejects a non-http(s) URL (400)", async () => {
    const bad = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/site/preview-url",
      headers: authHeaders(admin),
      payload: { url: "not-a-url" },
    });
    expect(bad.statusCode).toBe(400);

    const clear = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/site/preview-url",
      headers: authHeaders(admin),
      payload: { url: "" },
    });
    expect(clear.statusCode).toBe(200);
    const site = await s.app.inject({ method: "GET", url: "/api/v1/manage/site", headers: { cookie: admin.cookie } });
    expect(site.json().previewBaseUrl).toBe("");
  });

  it("GET /manage/users returns the four seeded roles; there is NO get-single-user route (404)", async () => {
    const list = await s.app.inject({ method: "GET", url: "/api/v1/manage/users", headers: { cookie: admin.cookie } });
    expect(list.statusCode).toBe(200);
    const users = list.json<Array<{ id: string; email: string; roles: string[] }>>();
    const emails = users.map((u) => u.email).sort();
    expect(emails).toEqual(
      ["admin@paperboy.test", "author@paperboy.test", "editor@paperboy.test", "viewer@paperboy.test"].sort(),
    );
    const adminUser = users.find((u) => u.email === "admin@paperboy.test")!;

    const single = await s.app.inject({ method: "GET", url: `/api/v1/manage/users/${adminUser.id}`, headers: { cookie: admin.cookie } });
    expect(single.statusCode).toBe(404);
  });

  it("webhooks: list + create + delete exist; there is NO detail/update route (GET/PUT :id → 404)", async () => {
    const create = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/webhooks",
      headers: authHeaders(admin),
      payload: { name: "gap hook", url: "https://hook.example.com/x", events: ["content.published"] },
    });
    expect(create.statusCode).toBe(200);
    const id = create.json().id as number;
    expect(typeof create.json().secret).toBe("string");

    const detail = await s.app.inject({ method: "GET", url: `/api/v1/manage/webhooks/${id}`, headers: { cookie: admin.cookie } });
    expect(detail.statusCode).toBe(404);
    const update = await s.app.inject({ method: "PUT", url: `/api/v1/manage/webhooks/${id}`, headers: authHeaders(admin), payload: { name: "x" } });
    expect(update.statusCode).toBe(404);

    const del = await s.app.inject({ method: "DELETE", url: `/api/v1/manage/webhooks/${id}`, headers: authHeaders(admin) });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });
  });

  it("DELETE /locales/:code that is ANOTHER locale's fallback ORPHANS that fallback to null (not blocked, not reassigned)", async () => {
    const mkLocale = (code: string, displayName: string, fallback: string | null) =>
      s.app.inject({
        method: "POST",
        url: "/api/v1/manage/locales",
        headers: authHeaders(admin),
        payload: { code, displayName, fallbackLocaleCode: fallback },
      });
    expect((await mkLocale("xx", "Lang XX", null)).statusCode).toBe(200);
    expect((await mkLocale("zz", "Lang ZZ", "xx")).statusCode).toBe(200);

    const before = await s.app.inject({ method: "GET", url: "/api/v1/manage/locales/all", headers: { cookie: admin.cookie } });
    const zzBefore = before.json<Array<{ code: string; fallbackLocaleCode: string | null }>>().find((l) => l.code === "zz")!;
    expect(zzBefore.fallbackLocaleCode).toBe("xx");

    const del = await s.app.inject({ method: "DELETE", url: "/api/v1/manage/locales/xx", headers: authHeaders(admin) });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const after = await s.app.inject({ method: "GET", url: "/api/v1/manage/locales/all", headers: { cookie: admin.cookie } });
    const all = after.json<Array<{ code: string; fallbackLocaleCode: string | null }>>();
    expect(all.find((l) => l.code === "xx")).toBeUndefined();
    const zzAfter = all.find((l) => l.code === "zz")!;
    expect(zzAfter.fallbackLocaleCode).toBeNull();
  });

  it("DELETE /locales/:code is BLOCKED (409) when the locale holds content", async () => {
    const del = await s.app.inject({ method: "DELETE", url: "/api/v1/manage/locales/nb", headers: authHeaders(admin) });
    expect(del.statusCode).toBe(409);
  });

  it("DELETE /locales/:code is BLOCKED (409) for the default locale", async () => {
    const del = await s.app.inject({ method: "DELETE", url: "/api/v1/manage/locales/en", headers: authHeaders(admin) });
    expect(del.statusCode).toBe(409);
  });

  it("DELETE /content-types/:name for a type IN USE → 409 (contentTypeUsage guard)", async () => {
    const del = await s.app.inject({ method: "DELETE", url: "/api/v1/manage/content-types/LandingPage", headers: authHeaders(admin) });
    expect(del.statusCode).toBe(409);
  });

  it("DELETE /content-types/:name for an UNUSED type succeeds (200)", async () => {
    const def = {
      name: "GapWidget",
      displayName: "Gap Widget",
      kind: "block" as const,
      description: "Throwaway type for the delete-unused test.",
      icon: "square",
      fields: [
        { name: "label", displayName: "Label", type: "text" as const, localized: false, required: false, delivery: "public" as const, group: "Content" },
      ],
    };
    const create = await s.app.inject({ method: "POST", url: "/api/v1/manage/content-types", headers: authHeaders(admin), payload: def });
    expect(create.statusCode).toBe(200);

    const del = await s.app.inject({ method: "DELETE", url: "/api/v1/manage/content-types/GapWidget", headers: authHeaders(admin) });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });
  });
});
