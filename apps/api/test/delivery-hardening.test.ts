import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("delivery hardening (P2)", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  const pub = { authorization: `Bearer ${PUBLIC_KEY}` };

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("#5: a retyped field does not leak the old structured value's private contents", async () => {
    const blockType = {
      name: "RetypeLeakBlock",
      displayName: "Retype Leak Block",
      kind: "block",
      fields: [
        { name: "label", displayName: "Label", type: "text", delivery: "public" },
        { name: "secret", displayName: "Secret", type: "text", delivery: "private" },
      ],
    };
    expect((await s.app.inject({ method: "POST", url: "/api/v1/manage/content-types", headers: authHeaders(admin), payload: blockType })).statusCode).toBe(200);

    const pageType = {
      name: "RetypeLeakPage",
      displayName: "Retype Leak Page",
      kind: "page",
      fields: [{ name: "body", displayName: "Body", type: "contentArea", delivery: "public", allowedBlocks: [] }],
    };
    expect((await s.app.inject({ method: "POST", url: "/api/v1/manage/content-types", headers: authHeaders(admin), payload: pageType })).statusCode).toBe(200);

    const created = await s.app.inject({ method: "POST", url: "/api/v1/manage/content", headers: authHeaders(admin), payload: { type: "RetypeLeakPage", locale: "en", name: "Retype victim" } });
    const id = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { body: [{ key: "b1", blockType: "RetypeLeakBlock", display: "automatic", shared: false, ref: null, inline: { label: "visible", secret: "SENTINEL_LEAK" } }] } },
    });
    expect((await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${id}/publish?locale=en`, headers: authHeaders(admin) })).statusCode).toBe(200);

    const before = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: pub });
    expect(before.body).not.toContain("SENTINEL_LEAK");

    const retyped = { ...pageType, fields: [{ name: "body", displayName: "Body", type: "text", delivery: "public" }] };
    expect((await s.app.inject({ method: "PUT", url: "/api/v1/manage/content-types/RetypeLeakPage", headers: authHeaders(admin), payload: retyped })).statusCode).toBe(200);

    const after = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: pub });
    expect(after.statusCode).toBe(200);
    expect(after.body).not.toContain("SENTINEL_LEAK");
    expect(Array.isArray(after.json().data.body)).toBe(false);
  });

  it("#5b: a contentArea → richtext retype does not leak either (the richtext branch took any object, arrays included)", async () => {
    const pageType = {
      name: "RetypeLeakRichPage",
      displayName: "Retype Leak Rich Page",
      kind: "page",
      fields: [{ name: "body", displayName: "Body", type: "contentArea", delivery: "public", allowedBlocks: [] }],
    };
    expect((await s.app.inject({ method: "POST", url: "/api/v1/manage/content-types", headers: authHeaders(admin), payload: pageType })).statusCode).toBe(200);
    const created = await s.app.inject({ method: "POST", url: "/api/v1/manage/content", headers: authHeaders(admin), payload: { type: "RetypeLeakRichPage", locale: "en", name: "Retype rich victim" } });
    const id = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { body: [{ key: "b1", blockType: "RetypeLeakBlock", display: "automatic", shared: false, ref: null, inline: { label: "visible", secret: "SENTINEL_LEAK_RICH" } }] } },
    });
    expect((await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${id}/publish?locale=en`, headers: authHeaders(admin) })).statusCode).toBe(200);

    const retyped = { ...pageType, fields: [{ name: "body", displayName: "Body", type: "richtext", delivery: "public" }] };
    expect((await s.app.inject({ method: "PUT", url: "/api/v1/manage/content-types/RetypeLeakRichPage", headers: authHeaders(admin), payload: retyped })).statusCode).toBe(200);

    const after = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: pub });
    expect(after.statusCode).toBe(200);
    expect(after.body).not.toContain("SENTINEL_LEAK_RICH");
    expect(Array.isArray(after.json().data.body)).toBe(false);
  });

  it("#6: noIndex set on one locale hides the sibling locale from the inventory too", async () => {
    const homeId = s.ids.homeId;
    const get = async (locale: string) => (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${homeId}?locale=${locale}`, headers: { cookie: admin.cookie } })).json();

    const en = await get("en");
    await s.app.inject({ method: "PUT", url: `/api/v1/manage/content/${homeId}?locale=en`, headers: authHeaders(admin), payload: { data: { ...en.data, noIndex: true } } });
    await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${homeId}/publish?locale=en`, headers: authHeaders(admin) });
    await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${homeId}/publish?locale=nb`, headers: authHeaders(admin) });

    const res = await s.app.inject({ method: "GET", url: "/api/v1/delivery/pages", headers: pub });
    const pages = res.json<{ pages: Array<{ name: string; locale: string; noIndex: boolean }> }>().pages;
    const enRow = pages.find((p) => p.locale === "en" && p.name === "Home");
    const nbRow = pages.find((p) => p.locale === "nb" && p.name === "Hjem");
    expect(enRow?.noIndex).toBe(true);
    expect(nbRow?.noIndex).toBe(true);
  });
});
