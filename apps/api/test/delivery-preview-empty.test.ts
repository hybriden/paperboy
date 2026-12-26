import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PREVIEW_KEY, PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("delivery preview — empty editable fields are present (on-page edit targets)", () => {
  let s: Suite;
  let ed: Awaited<ReturnType<typeof login>>;
  const prev = { authorization: `Bearer ${PREVIEW_KEY}` };
  const pub = { authorization: `Bearer ${PUBLIC_KEY}` };

  beforeAll(async () => {
    s = await setupApi();
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("preview emits unset text/richtext fields as empty; published omits them", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Sparse Article" },
    });
    expect(created.statusCode, created.body).toBe(200);
    const docId = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${docId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Just a heading" } },
    });

    const preview = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${docId}?locale=en`, headers: prev });
    expect(preview.statusCode, preview.body).toBe(200);
    const pdata = preview.json().data as Record<string, unknown>;
    expect("intro" in pdata).toBe(true);
    expect(pdata.intro).toBeNull();
    expect("metaTitle" in pdata).toBe(true);
    expect(pdata.metaTitle).toBe("");
    expect(pdata.heading).toBe("Just a heading");
    expect(pdata.mainArea).toEqual([]);

    await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${docId}/publish?locale=en`, headers: authHeaders(ed) });
    const published = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${docId}?locale=en`, headers: pub });
    expect(published.statusCode, published.body).toBe(200);
    const data = published.json().data as Record<string, unknown>;
    expect("intro" in data).toBe(false);
    expect("metaTitle" in data).toBe(false);
    expect(data.heading).toBe("Just a heading");
    expect(data.mainArea).toEqual([]);
  });
});
