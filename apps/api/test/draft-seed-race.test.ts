import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("updateContent — concurrent draft-seed yields 409, never an opaque 500", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("concurrent edits of a freshly-published item never return 500", async () => {
    const created = await s.app.inject({ method: "POST", url: "/api/v1/manage/content", headers: authHeaders(admin), payload: { type: "ArticlePage", locale: "en", name: "Seed Race" } });
    const id = created.json().documentId as string;
    await s.app.inject({ method: "PUT", url: `/api/v1/manage/content/${id}?locale=en`, headers: authHeaders(admin), payload: { data: { heading: "Base" } } });
    await s.app.inject({ method: "POST", url: `/api/v1/manage/content/${id}/publish?locale=en`, headers: authHeaders(admin) });

    const edits = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        s.app.inject({ method: "PUT", url: `/api/v1/manage/content/${id}?locale=en`, headers: authHeaders(admin), payload: { data: { heading: `Edit ${i}` } } }),
      ),
    );
    const codes = edits.map((e) => e.statusCode);
    expect(codes).not.toContain(500);
    expect(codes.every((c) => c === 200 || c === 409)).toBe(true);
  });
});
