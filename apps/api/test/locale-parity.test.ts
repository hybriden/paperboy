import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("locale parity: management URL vs delivery + non-localized field sharing", () => {
  let s: Suite;
  let ed: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    s = await setupApi();
    ed = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  async function create(type: string, name: string, parentId?: string) {
    const r = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type, locale: "en", name, ...(parentId ? { parentId } : {}) },
    });
    expect(r.statusCode).toBe(200);
    return r.json<{ documentId: string; slug: string }>();
  }
  async function put(documentId: string, locale: string, payload: Record<string, unknown>) {
    const r = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=${locale}`,
      headers: authHeaders(ed),
      payload,
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Record<string, unknown>>();
  }
  async function publish(documentId: string, locale: string) {
    const r = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${documentId}/publish?locale=${locale}`,
      headers: authHeaders(ed),
    });
    expect(r.statusCode, r.body).toBe(200);
  }

  it("A: management urlPath falls back along the locale chain for ancestors, like delivery does", async () => {
    const parent = await create("ListPage", "Docs section");
    await put(parent.documentId, "en", { data: { heading: "Docs", listedType: "ArticlePage" } });
    await publish(parent.documentId, "en");

    const child = await create("ArticlePage", "Veiledning", parent.documentId);
    await put(child.documentId, "nb", { data: { heading: "Norsk veiledning" } });
    await publish(child.documentId, "nb");

    const delivered = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${child.documentId}?locale=nb`,
      headers: { "x-api-key": PUBLIC_KEY },
    });
    expect(delivered.statusCode).toBe(200);
    expect(delivered.json<{ urlPath: string }>().urlPath).toBe("/docs-section/veiledning");

    const managed = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${child.documentId}?locale=nb`,
      headers: authHeaders(ed),
    });
    expect(managed.statusCode).toBe(200);
    expect(managed.json<{ urlPath: string | null }>().urlPath).toBe("/docs-section/veiledning");
  });

  it("A2: the AI-translate seed payload (translated name + SOURCE slug + data) yields a working URL", async () => {
    const parent = await create("ListPage", "Articles");
    await put(parent.documentId, "en", { data: { heading: "Articles", listedType: "BlogPost" } });
    await publish(parent.documentId, "en");
    const post = await create("BlogPost", "Translate me", parent.documentId);
    await put(post.documentId, "en", { data: { title: "Translate me", body: "Hello" } });
    await publish(post.documentId, "en");

    const seeded = await put(post.documentId, "nb", {
      name: "Oversett meg",
      slug: "translate-me",
      data: { title: "Oversett meg", body: "Hei" },
    });
    expect(seeded.slug).toBe("translate-me");
    expect(seeded.urlPath).toBe("/articles/translate-me");
  });

  it("B: a published non-localized field is served to every locale via the fallback chain", async () => {
    const post = await create("BlogPost", "Delte felter");
    await put(post.documentId, "en", {
      data: { title: "Shared fields", author: "Hans Christian", publishDate: "2026-06-07T09:00:00.000Z" },
    });
    await publish(post.documentId, "en");
    await put(post.documentId, "nb", { data: { title: "Delte felter" } });
    await publish(post.documentId, "nb");

    const nb = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${post.documentId}?locale=nb`,
      headers: { "x-api-key": PUBLIC_KEY },
    });
    expect(nb.statusCode).toBe(200);
    const data = nb.json<{ data: Record<string, unknown> }>().data;
    expect(data.title).toBe("Delte felter");
    expect(data.author).toBe("Hans Christian");
    expect(data.publishDate).toBe("2026-06-07T09:00:00.000Z");
  });

  it("C: a HUMAN publishing Norwegian text in the en branch is never blocked by the language guard", async () => {
    const post = await create("BlogPost", "Norsk i en-gren med vilje");
    await put(post.documentId, "en", {
      data: {
        title: "Norsk i en-gren med vilje",
        body: "Dette er en norsk tekst som en redaktør helt bevisst publiserer i den engelske grenen. Det er ikke systemets jobb å overprøve et menneske som har sett innholdet og vet hva det gjør med språk og grener på nettstedet sitt.",
      },
    });
    const r = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${post.documentId}/publish?locale=en`,
      headers: authHeaders(ed),
    });
    expect(r.statusCode, r.body).toBe(200);
  });

  it("D: a HUMAN may create a deliberate off-type sub-page under a list page (never blocked)", async () => {
    const r = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "ArticlePage", locale: "en", name: "About this blog", parentId: s.ids.blogId },
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().type).toBe("ArticlePage");
  });

  it("B (no-leak): a non-localized value that exists only in an UNPUBLISHED draft never reaches public delivery", async () => {
    const post = await create("BlogPost", "Draft leak check");
    await put(post.documentId, "nb", { data: { title: "Norsk" } });
    await publish(post.documentId, "nb");
    await put(post.documentId, "en", { data: { title: "Draft only", author: "Hemmelig Forfatter" } });

    const nb = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${post.documentId}?locale=nb`,
      headers: { "x-api-key": PUBLIC_KEY },
    });
    expect(nb.statusCode).toBe(200);
    const data = nb.json<{ data: Record<string, unknown> }>().data;
    expect(data.author).toBeUndefined();
  });
});
