import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PREVIEW_KEY, PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("A content-area teaser pointing at a draft page", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  const prev = { authorization: `Bearer ${PREVIEW_KEY}` };
  const pub = { authorization: `Bearer ${PUBLIC_KEY}` };

  const create = async (name: string): Promise<string> => {
    const res = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(admin),
      payload: { type: "LandingPage", locale: "en", name },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().documentId as string;
  };

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("is dropped from published delivery, and /manage/pages reports the target as unpublished", async () => {
    const target = await create("Draft teaser target");
    const host = await create("Teaser host");

    const put = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${host}?locale=en`,
      headers: authHeaders(admin),
      payload: {
        data: {
          heading: "Host heading",
          mainArea: [{ key: "k1", blockType: "LandingPage", ref: target, display: "automatic" }],
        },
      },
    });
    expect(put.statusCode, put.body).toBe(200);

    const published = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${host}/publish?locale=en`,
      headers: authHeaders(admin),
    });
    expect(published.statusCode, published.body).toBe(200);

    const previewRes = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${host}?locale=en&populate=0`,
      headers: prev,
    });
    expect(previewRes.statusCode).toBe(200);
    const previewArea = previewRes.json().data.mainArea as unknown[];
    expect(previewArea).toHaveLength(1);
    expect(previewArea[0]).toMatchObject({ shared: true, content: { documentId: target } });

    const publicRes = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${host}?locale=en&populate=0`,
      headers: pub,
    });
    expect(publicRes.statusCode).toBe(200);
    expect(publicRes.json().data.mainArea).toEqual([]);
    expect(publicRes.body).not.toContain(target);

    const pages = await s.app.inject({ method: "GET", url: "/api/v1/manage/pages", headers: authHeaders(admin) });
    expect(pages.statusCode).toBe(200);
    const byId = new Map(pages.json<{ documentId: string; locales: Record<string, { status: string }> }[]>().map((p) => [p.documentId, p]));
    expect(byId.get(target)?.locales).toEqual({ en: { status: "draft", hasUnpublishedChanges: true } });
    expect(byId.get(host)?.locales.en.status).toBe("published");
  });
});
