import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

// Why: A list ETag is the max cv of the items it returns, so a withdrawal may not move it; do not make lists answer 304 from it.
describe("withdrawal removes content from the published perspective", () => {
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

  async function publishedPage(name: string): Promise<string> {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(admin),
      payload: { type: "ArticlePage", parentId: null, locale: "en", name },
    });
    expect(created.statusCode, created.body).toBe(200);
    const documentId = created.json().documentId as string;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { heading: name } },
    });
    const published = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/publish?locale=en`,
      headers: authHeaders(admin),
    });
    expect(published.statusCode, published.body).toBe(200);
    return documentId;
  }

  const publishedIds = async (): Promise<string[]> => {
    const r = await s.app.inject({
      method: "GET",
      url: "/api/v1/delivery/content?type=ArticlePage&locale=en",
      headers: pub,
    });
    expect(r.statusCode, r.body).toBe(200);
    return (r.json().items as { documentId: string }[]).map((i) => i.documentId);
  };

  it("an unpublished page leaves the published list", async () => {
    const documentId = await publishedPage("Withdrawal Unpublish");
    expect(await publishedIds()).toContain(documentId);

    const un = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/unpublish?locale=en`,
      headers: authHeaders(admin),
    });
    expect(un.statusCode, un.body).toBe(200);
    expect(await publishedIds()).not.toContain(documentId);
  });

  it("a trashed page leaves the published list", async () => {
    const documentId = await publishedPage("Withdrawal Trash");
    expect(await publishedIds()).toContain(documentId);

    const trashed = await s.app.inject({
      method: "DELETE",
      url: `/api/v1/manage/content/${documentId}`,
      headers: authHeaders(admin),
    });
    expect(trashed.statusCode, trashed.body).toBe(200);
    expect(await publishedIds()).not.toContain(documentId);
  });

  it("withdrawal allocates a new cv on the row (prerequisite for invalidation)", async () => {
    const documentId = await publishedPage("Withdrawal Cv");
    const before = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${documentId}?locale=en`,
      headers: pub,
    });
    expect(before.statusCode).toBe(200);
    const cvBefore = before.json().cv as number;

    await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/unpublish?locale=en`,
      headers: authHeaders(admin),
    });

    await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/publish?locale=en`,
      headers: authHeaders(admin),
    });
    const after = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${documentId}?locale=en`,
      headers: pub,
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().cv as number).toBeGreaterThan(cvBefore + 1);
  });
});
