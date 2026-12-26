import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("update_content ergonomics: helpful errors + merge mode", () => {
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
      payload: { type: "LandingPage", locale: "en", name: "Ergo Page" },
    });
    pageId = created.json().documentId;
    await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        name: "Ergo Page",
        slug: "ergo-page",
        data: { heading: "Original heading", intro: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Intro" }] }] }, mainArea: [] },
      },
    });
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("slugifyValues select: every surface writes canonical tag slugs (no 'AI'/'ai' fragmentation)", async () => {
    const admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    const type = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content-types",
      headers: authHeaders(admin),
      payload: {
        name: "TaggedNote",
        displayName: "Tagged note",
        kind: "block",
        fields: [{ name: "tags", displayName: "Tags", type: "select", multiple: true, slugifyValues: true, delivery: "public" }],
      },
    });
    expect(type.statusCode, type.body).toBe(200);

    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "TaggedNote", locale: "en", name: "Tagged" },
    });
    expect(created.statusCode, created.body).toBe(200);
    const id = created.json().documentId as string;
    const put = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { tags: ["AI", "ai", "Llama.CPP", "RTX Spark"] } },
    });
    expect(put.statusCode, put.body).toBe(200);
    const got = await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${id}?locale=en`, headers: authHeaders(ed) });
    expect(got.json().data.tags).toEqual(["ai", "llama-cpp", "rtx-spark"]);
  });

  it("uncoercible shapes → an error that names the expected format + example", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { name: "Ergo Page", data: { heading: { foo: 1 }, mainArea: { foo: 1 } } },
    });
    expect(res.statusCode).toBe(422);
    const msg = res.json().message as string;
    expect(msg).toContain("'heading' is a text field");
    expect(msg).toContain("send a plain string");
    expect(msg).toContain("'mainArea' is a contentArea field");
    expect(msg).toContain("ARRAY of block instances");
  });

  it("rejects a non-TipTap rich-text dialect on a richtext field (would render blank, must not persist)", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { name: "Ergo Page", merge: true, data: { intro: { blocks: [{ type: "paragraph", text: "Hello" }], version: "2.30" } } },
    });
    expect(res.statusCode).toBe(422);
    const msg = res.json().message as string;
    expect(msg).toContain("'intro' is a richtext field");
    expect(msg).toContain("TipTap document");
  });

  it("tolerantly coerces the field-shape mistakes agents make", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          heading: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Coerced heading" }] }] },
          mainArea: { key: "b1", blockType: "HeroBlock", display: "full", ref: null, inline: { title: "Hi" } },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const got = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json();
    expect(got.data.heading).toBe("Coerced heading");
    expect(Array.isArray(got.data.mainArea)).toBe(true);
    expect(got.data.mainArea[0].blockType).toBe("HeroBlock");
  });

  it("a short-keyed object like {id:'abc'} on a text field is REJECTED (422 naming the field), not unwrapped", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { heading: { id: "abc" } } },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().message).toContain("heading");
    const got = await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) });
    expect(got.json().data.heading).not.toBe("abc");
    expect(typeof got.json().data.heading).toBe("string");
  });

  it("a raw URL in an image field is REJECTED with an error naming the field and the import path", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { ogImage: "https://images.unsplash.com/photo-1608742213509?fm=jpg&w=1080" } },
    });
    expect(res.statusCode).toBe(422);
    const msg = res.json().message as string;
    expect(msg).toContain("ogImage");
    expect(msg).toContain("not a URL");
    expect(msg).toContain("upload_asset");
    expect(msg).toContain("'ogImage' is a image field");
  });

  it("an empty-string image value is stored as null (cleared), never as an empty pseudo-id", async () => {
    const set = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { ogImage: "0j4U5aAj9WqmLUFW4I_iGaxN" } },
    });
    expect(set.statusCode).toBe(200);
    const clear = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { ogImage: "" } },
    });
    expect(clear.statusCode).toBe(200);
    const got = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json();
    expect(got.data.ogImage).toBeNull();
  });

  it("strips empty text nodes from richtext (ProseMirror rejects them → blank editor)", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          intro: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Built with " },
                  { type: "text", text: "MCP", marks: [{ type: "bold" }] },
                  { type: "text", text: "" },
                ],
              },
            ],
          },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const got = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json();
    const para = got.data.intro.content[0];
    expect(para.content).toHaveLength(2);
    expect(para.content.map((n: { text: string }) => n.text)).toEqual(["Built with ", "MCP"]);
  });

  it("normalizes richtext outside the editor schema (unknown nodes/marks → blank editor)", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          intro: {
            type: "doc",
            content: [
              { type: "separator" },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "kept ", marks: [{ type: "strong" }] },
                  { type: "text", text: "styled", marks: [{ type: "highlight" }] },
                ],
              },
              { type: "bullet_list", content: [{ type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "item" }] }] }] },
              { type: "callout", content: [{ type: "text", text: "salvaged" }] },
            ],
          },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const intro = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json().data.intro;
    expect(intro.content.map((n: { type: string }) => n.type)).toEqual(["horizontalRule", "paragraph", "bulletList", "paragraph"]);
    expect(intro.content[1].content[0].marks).toEqual([{ type: "bold" }]);
    expect(intro.content[1].content[1].marks).toEqual([]);
    expect(intro.content[2].content[0].type).toBe("listItem");
    expect(intro.content[3].content[0].text).toBe("salvaged");
  });

  it("richtext images: kept at block level, hoisted out of paragraphs, srcless dropped", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          intro: {
            type: "doc",
            content: [
              { type: "image", attrs: { src: "/uploads/a.png", alt: "A" } },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "around " },
                  { type: "image", attrs: { src: "/uploads/b.png", alt: "B" } },
                ],
              },
              { type: "img", attrs: { src: "/uploads/c.png" } },
              { type: "image", attrs: { alt: "no src" } },
            ],
          },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const intro = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json().data.intro;
    expect(intro.content.map((n: { type: string }) => n.type)).toEqual(["image", "paragraph", "image", "image"]);
    expect(intro.content[1].content.map((n: { type: string }) => n.type)).toEqual(["text"]);
    expect(intro.content[2].attrs.src).toBe("/uploads/b.png");
    expect(intro.content[3].attrs.src).toBe("/uploads/c.png");
  });

  it("delivery absolutizes richtext image srcs", async () => {
    const publish = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${pageId}/publish?locale=en`,
      headers: authHeaders(ed),
    });
    expect(publish.statusCode).toBe(200);
    const res = await s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/${pageId}?locale=en`,
      headers: { "x-api-key": "pk_live_test_public" },
    });
    expect(res.statusCode).toBe(200);
    const intro = res.json().data.intro;
    expect(intro.content[0].attrs.src).toBe("http://localhost:8091/uploads/a.png");
  });

  it("unwraps locale-map values ({en: ...}) — the exact mistake a real agent burned 12 attempts on", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          heading: { en: "Locale-wrapped heading" },
          intro: { nb: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Eneste nøkkel" }] }] } },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const got = (await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) })).json();
    expect(got.data.heading).toBe("Locale-wrapped heading");
    expect(got.data.intro.type).toBe("doc");
  });

  it("converts a TipTap doc sent to a MARKDOWN field into real Markdown (structure kept)", async () => {
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(ed),
      payload: { type: "BlogPost", locale: "en", name: "Md Coercion", parentId: s.ids.blogId },
    });
    const id = created.json().documentId;
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(ed),
      payload: {
        merge: true,
        data: {
          title: "Md Coercion",
          body: {
            type: "doc",
            content: [
              { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "The Numbers That Matter" }] },
              { type: "paragraph", content: [{ type: "text", text: "Gartner's latest research says " }, { type: "text", text: "75%", marks: [{ type: "bold" }] }, { type: "text", text: " of new apps." }] },
              { type: "bulletList", content: [
                { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "First point" }] }] },
                { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Second point" }] }] },
              ] },
            ],
          },
        },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json().data.body as string;
    expect(typeof body).toBe("string");
    expect(body).toBe("## The Numbers That Matter\n\nGartner's latest research says **75%** of new apps.\n\n- First point\n- Second point");
  });

  it("merge mode patches one field and leaves the rest intact", async () => {
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${pageId}?locale=en`,
      headers: authHeaders(ed),
      payload: { merge: true, data: { heading: "Patched heading" } },
    });
    expect(res.statusCode).toBe(200);
    const got = await s.app.inject({ method: "GET", url: `/api/v1/manage/content/${pageId}?locale=en`, headers: authHeaders(ed) });
    const data = got.json().data;
    expect(data.heading).toBe("Patched heading");
    expect(data.intro?.type).toBe("doc");
    expect(Array.isArray(data.mainArea)).toBe(true);
  });
});
