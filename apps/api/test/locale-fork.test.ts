import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("locale fork: name/slug inheritance + Untitled publish guard", () => {
  let s: Suite;
  let ed: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    s = await setupApi();
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("first write in a new locale inherits name + slug from the source locale (the incident flow)", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Japansk interiør: Fra tatamistuer til Japandi" },
    });
    expect(created.statusCode).toBe(200);
    const documentId = created.json().documentId as string;
    expect(created.json().slug).toBe("japansk-interior-fra-tatamistuer-til-japandi");

    const updated = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=nb`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Norsk overskrift" } },
    });
    expect(updated.statusCode).toBe(200);

    expect(updated.json().name).toBe("Japansk interiør: Fra tatamistuer til Japandi");
    expect(updated.json().slug).toBe("japansk-interior-fra-tatamistuer-til-japandi");

    const published = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/publish?locale=nb`,
      headers: authHeaders(ed),
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().name).toBe("Japansk interiør: Fra tatamistuer til Japandi");
  });

  it("an explicitly passed name still wins over inheritance on the fork", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Source Name" },
    });
    const documentId = created.json().documentId as string;
    const updated = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=nb`,
      headers: authHeaders(ed),
      payload: { name: "Norsk navn", data: { heading: "Hei" } },
    });
    expect(updated.json().name).toBe("Norsk navn");
    expect(updated.json().slug).toBe("norsk-navn");
  });

  it("publish refuses a version still named 'Untitled' with a self-teaching error", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Untitled" },
    });
    const documentId = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Valid content, placeholder name" } },
    });
    const published = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/publish?locale=en`,
      headers: authHeaders(ed),
    });
    expect(published.statusCode).toBe(422);
    const msg = published.json().message as string;
    expect(msg).toContain("Untitled");
    expect(msg).toMatch(/name/i);
    expect(msg).toContain("update_content");
  });
});
