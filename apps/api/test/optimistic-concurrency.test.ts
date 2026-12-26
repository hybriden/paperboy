import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("optimistic concurrency on the working draft", () => {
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

  const read = async (documentId: string) => {
    const r = await s.app.inject({
      method: "GET",
      url: `/api/v1/manage/content/${documentId}?locale=en`,
      headers: authHeaders(admin),
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json<{ revision: number; data: Record<string, unknown> }>();
  };

  const write = (documentId: string, payload: Record<string, unknown>) =>
    s.app.inject({
      method: "PUT",
      url: `/api/v1/manage/content/${documentId}?locale=en`,
      headers: authHeaders(admin),
      payload,
    });

  it("hands out a revision with the content", async () => {
    const id = await newPage("Concurrency Revision");
    const before = await read(id);
    expect(typeof before.revision).toBe("number");

    const res = await write(id, { data: { heading: "First" }, revision: before.revision });
    expect(res.statusCode, res.body).toBe(200);
    expect((await read(id)).revision).not.toBe(before.revision);
  });

  it("REFUSES a write from a stale snapshot instead of clobbering", async () => {
    const id = await newPage("Concurrency Lost Update");
    const stale = await read(id);

    const b = await read(id);
    expect(await write(id, { data: { seoNotes: "B's research" }, revision: b.revision }).then((r) => r.statusCode)).toBe(200);

    const res = await write(id, { data: { heading: "A's title" }, revision: stale.revision });
    expect(res.statusCode, "a stale full-replace must not succeed").toBe(409);

    expect((await read(id)).data.seoNotes).toBe("B's research");
  });

  it("the 409 is self-teaching: says what happened and what to do (rule #2)", async () => {
    const id = await newPage("Concurrency Message");
    const stale = await read(id);
    await write(id, { data: { seoNotes: "moved on" }, revision: stale.revision });

    const res = await write(id, { data: { heading: "clobber" }, revision: stale.revision });
    const message = res.json().message as string;
    expect(message).toMatch(/chang|modif|since/i);
    expect(message).toMatch(/re-?read|reload|GET/i);
    expect(res.json().error).toBe("conflict");
  });

  it("a correct revision chain saves repeatedly", async () => {
    const id = await newPage("Concurrency Chain");
    for (const heading of ["one", "two", "three"]) {
      const cur = await read(id);
      const res = await write(id, { data: { heading }, revision: cur.revision });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect((await read(id)).data.heading).toBe("three");
  });

  it("stays backwards compatible: a caller that sends no revision still writes", async () => {
    const id = await newPage("Concurrency Optional");
    const res = await write(id, { data: { heading: "no token" } });
    expect(res.statusCode, res.body).toBe(200);
  });

  it("does not fire on a merge write (it reads current data at write time)", async () => {
    const id = await newPage("Concurrency Merge");
    const stale = await read(id);
    await write(id, { data: { seoNotes: "keep me" }, revision: stale.revision });

    const res = await write(id, { data: { heading: "merged" }, merge: true });
    expect(res.statusCode, res.body).toBe(200);
    const after = await read(id);
    expect(after.data.seoNotes).toBe("keep me");
    expect(after.data.heading).toBe("merged");
  });

  it("a mismatched revision leaves the stored draft completely untouched", async () => {
    const id = await newPage("Concurrency No Partial");
    const stale = await read(id);
    await write(id, { data: { heading: "B wrote this", seoNotes: "and this" }, revision: stale.revision });
    const afterB = await read(id);

    await write(id, { data: { heading: "A clobber" }, revision: stale.revision });
    const afterA = await read(id);
    expect(afterA.data).toEqual(afterB.data);
    expect(afterA.revision).toBe(afterB.revision);
  });
});
