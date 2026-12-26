import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("discard-draft cannot orphan a never-published page", () => {
  let s: Suite;
  let ed: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    s = await setupApi();
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("refuses the discard and leaves the page listed under its real name", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Never published" },
    });
    const id = created.json().documentId as string;

    const discard = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/discard-draft?locale=en`,
      headers: authHeaders(ed),
    });
    expect(discard.statusCode).toBe(400);
    expect(discard.json().message).toMatch(/trash/i);

    const tree = await s.app.inject({
      method: "GET",
      url: "/api/v1/manage/content/tree",
      headers: authHeaders(ed),
    });
    const node = tree.json().find((n: { documentId: string }) => n.documentId === id);
    expect(node).toBeDefined();
    expect(node.name).toBe("Never published");
    expect(node.documentId).not.toBe(node.name);

    const read = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().versionNumber).toBeGreaterThan(0);
  });

  it("no tree node is ever a version-less ghost", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Ghost candidate" },
    });
    const id = created.json().documentId as string;
    await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/discard-draft?locale=en`,
      headers: authHeaders(ed),
    });

    const tree = await s.app.inject({
      method: "GET",
      url: "/api/v1/manage/content/tree",
      headers: authHeaders(ed),
    });
    for (const node of tree.json<Array<{ documentId: string; name: string; locales: object }>>()) {
      expect(node.name).not.toBe(node.documentId);
      expect(Object.keys(node.locales).length).toBeGreaterThan(0);
    }
  });

  it("still discards normally when a published version remains", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "Published then edited" },
    });
    const id = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Live copy" } },
    });
    await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/publish?locale=en`,
      headers: authHeaders(ed),
    });
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
      payload: { data: { heading: "Unwanted edit" } },
    });

    const discard = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/discard-draft?locale=en`,
      headers: authHeaders(ed),
    });
    expect(discard.statusCode).toBe(200);

    const read = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
    });
    expect(read.json().data.heading).toBe("Live copy");
  });
});
