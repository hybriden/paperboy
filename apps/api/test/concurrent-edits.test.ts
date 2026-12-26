import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

const pub = { authorization: `Bearer ${PUBLIC_KEY}` };

describe("Concurrent / interleaved edits", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  let editor: Awaited<ReturnType<typeof login>>;
  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    editor = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  async function freshPage(name: string): Promise<string> {
    const res = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(admin),
      payload: { type: "ArticlePage", locale: "en", name },
    });
    expect(res.statusCode).toBe(200);
    return res.json().documentId as string;
  }

  it("two sessions PUT the same draft → last-write-wins, full REPLACE drops omitted fields", async () => {
    const id = await freshPage("Concurrent Draft");

    const a = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { heading: "Admin heading", canonicalUrl: "https://a.example" } },
    });
    expect(a.statusCode).toBe(200);
    expect(a.json().data.heading).toBe("Admin heading");
    expect(a.json().data.canonicalUrl).toBe("https://a.example");

    const b = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(editor),
      payload: { data: { heading: "Editor heading" } },
    });
    expect(b.statusCode).toBe(200);
    expect(b.json().data.heading).toBe("Editor heading");
    expect(b.json().data.canonicalUrl).toBeUndefined();

    const read = await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${id}?locale=en`, headers: { cookie: admin.cookie } });
    expect(read.json().data.heading).toBe("Editor heading");
    expect(read.json().data.canonicalUrl).toBeUndefined();
    expect(read.json().status).toBe("draft");
  });

  it("merge:true shallow-merges over the current working draft (preserves untouched fields)", async () => {
    const id = await freshPage("Mergeable Draft");

    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { heading: "Base heading", canonicalUrl: "https://keep.example" } },
    });
    const merged = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(editor),
      payload: { merge: true, data: { heading: "Patched heading" } },
    });
    expect(merged.statusCode).toBe(200);
    expect(merged.json().data.heading).toBe("Patched heading");
    expect(merged.json().data.canonicalUrl).toBe("https://keep.example");
  });

  it("update → publish → update again: draft and published versions stay separated under interleaving", async () => {
    const id = await freshPage("Lifecycle Page");

    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
      payload: { data: { heading: "Published heading" } },
    });

    const published = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/publish?locale=en`,
      headers: authHeaders(admin),
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().status).toBe("published");

    const deliv1 = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: pub });
    expect(deliv1.statusCode).toBe(200);
    expect(deliv1.json().data.heading).toBe("Published heading");

    const edited = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(editor),
      payload: { data: { heading: "Draft-only heading" } },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().status).toBe("published");
    expect(edited.json().hasUnpublishedChanges).toBe(true);

    const deliv2 = await s.app.inject({ method: "GET", url: `/api/v1/delivery/content/${id}?locale=en`, headers: pub });
    expect(deliv2.json().data.heading).toBe("Published heading");

    const draftRead = await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${id}?locale=en`, headers: { cookie: admin.cookie } });
    expect(draftRead.json().data.heading).toBe("Draft-only heading");
    expect(draftRead.json().status).toBe("published");
    expect(draftRead.json().hasUnpublishedChanges).toBe(true);
  });
});
