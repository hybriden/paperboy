import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("a document larger than the tsvector limit still saves", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  async function newPage(name: string): Promise<string> {
    const r = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/content",
      headers: authHeaders(admin),
      payload: { type: "ArticlePage", parentId: null, locale: "en", name },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().documentId as string;
  }

  const write = (documentId: string, data: Record<string, unknown>) =>
    s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=en`,
      headers: authHeaders(admin),
      payload: { data, merge: true },
    });

  // Why: The words must be distinct: Postgres limits lexeme bytes, and repeated text collapses to one lexeme.
  const chunk = (marker: string, from: number) =>
    Array.from({ length: 80_000 }, (_, i) => `${marker}${from + i}`).join(" ");

  const TSVECTOR_MAX_BYTES = 1_048_575;

  it("accumulates past the tsvector input limit without a 500", async () => {
    const id = await newPage("Large Doc Accumulate");

    const w1 = await write(id, { seoNotes: chunk("alpha", 0) });
    expect(w1.statusCode, `first write: ${w1.body.slice(0, 400)}`).toBe(200);
    expect((await write(id, { intro: chunk("beta", 1_000_000) })).statusCode).toBe(200);

    const third = await write(id, { heading: chunk("gamma", 2_000_000) });
    expect(third.statusCode, `third write: ${third.body.slice(0, 300)}`).toBe(200);

    const sized = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
    });
    const storedBytes = Buffer.byteLength(JSON.stringify(sized.json().data));
    expect(storedBytes, "fixture must exceed the limit to be meaningful").toBeGreaterThan(TSVECTOR_MAX_BYTES);

    const fourth = await write(id, { heading: "Still editable" });
    expect(fourth.statusCode, fourth.body).toBe(200);

    const read = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${id}?locale=en`,
      headers: authHeaders(admin),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().data.heading).toBe("Still editable");
  });

  it("stays findable by its NAME even when the vector had to be truncated", async () => {
    const id = await newPage("Kvitfjell Large Searchable");
    await write(id, { heading: "A Heading", intro: chunk("delta", 3_000_000) });

    const pub = await s.app.inject({
      method: "POST",
      url: `/api/v1/manage/content/${id}/publish?locale=en`,
      headers: authHeaders(admin),
    });
    expect(pub.statusCode, pub.body).toBe(200);

    const res = await s.app.inject({
      method: "GET",
      url: "/api/v1/delivery/search?q=Kvitfjell&limit=5",
      headers: { authorization: `Bearer ${PUBLIC_KEY}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json().items as { documentId: string }[]).some((i) => i.documentId === id)).toBe(true);
  });
});
