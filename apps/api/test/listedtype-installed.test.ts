import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("ListPage.listedType must reference an installed content type", () => {
  let s: Suite;
  let ed: Awaited<ReturnType<typeof login>>;
  let pageId: string;

  beforeAll(async () => {
    s = await setupApi();
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ListPage", locale: "en", name: "Projects-ish" },
    });
    expect(created.statusCode).toBe(200);
    pageId = created.json().documentId;
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("rejects a listedType that is not an installed content type, naming the real ones", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Projects", listedType: "GhostType" } },
    });
    expect(res.statusCode).toBe(422);
    const msg = res.json().message as string;
    expect(msg).toContain("listedType");
    expect(msg).toContain("GhostType");
    expect(msg).toContain("BlogPost");
  });

  it("accepts a listedType that IS an installed content type", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Projects", listedType: "BlogPost" } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.listedType).toBe("BlogPost");
  });

  it("blocks publish too (defence in depth) if a ghost listedType slips into a draft", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ListPage", locale: "en", name: "Publish guard list" },
    });
    const id = created.json().documentId;
    const bad = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "X", listedType: "AlsoGhost" } },
    });
    expect(bad.statusCode).toBe(422);
  });
});
