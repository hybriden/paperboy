import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PREVIEW_KEY, PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("delivery — fieldTypes (render by declared schema type, not value shape)", () => {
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

  it("top-level item carries fieldTypes for public fields; private fields are excluded", async () => {
    const r = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${s.ids.homeId}?locale=en`, headers: pub });
    expect(r.statusCode, r.body).toBe(200);
    const ft = r.json().fieldTypes as Record<string, string>;
    expect(ft).toBeTruthy();
    expect(ft.heading).toBe("text");
    expect(ft.intro).toBe("richtext");
    expect(ft.mainArea).toBe("contentArea");
    expect(ft.metaTitle).toBe("text");
  });

  it("a private field's name/type never appears in fieldTypes (no-leak)", async () => {
    const created = await s.app.inject({ method: "POST", url: "/api/v1/manage/content", headers: authHeaders(ed), payload: { type: "ArticlePage", locale: "en", name: "FT Article" } });
    const id = created.json().documentId as string;
    await s.app.inject({ method: "PUT", url: `/api/v1/manage/content/${id}?locale=en`, headers: authHeaders(ed), payload: { data: { heading: "H", seoNotes: "secret internal note" } } });

    const r = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: prev });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json();
    expect(body.fieldTypes.intro).toBe("richtext");
    expect("seoNotes" in body.fieldTypes).toBe(false);
    expect(JSON.stringify(body.fieldTypes)).not.toContain("seoNotes");
  });

  it("inline blocks in a content area carry their own fieldTypes", async () => {
    const r = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${s.ids.homeId}?locale=en&populate=2`, headers: pub });
    expect(r.statusCode, r.body).toBe(200);
    const area = (r.json().data.mainArea ?? []) as Array<{ blockType: string; shared: boolean; fieldTypes?: Record<string, string> }>;
    const inline = area.find((b) => !b.shared);
    expect(inline).toBeTruthy();
    expect(inline!.fieldTypes).toBeTruthy();
  });
});
