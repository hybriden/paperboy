import { type AccessContext, createContent, getAccessContext, listTrash, restoreContent, softDelete } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, login, setupApi } from "./helpers.js";

describe("restoreContent only restores the parent's own trash sweep", () => {
  let s: Suite;
  let ctx: AccessContext;

  beforeAll(async () => {
    s = await setupApi();
    const admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    const users = (await s.app.inject({ method: "GET", url: "/api/v1/manage/users", headers: { cookie: admin.cookie } })).json<Array<{ id: string; email: string }>>();
    ctx = await getAccessContext(s.app.db, users.find((u) => u.email === "admin@paperboy.test")!.id);
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("a child trashed in an earlier sweep stays trashed when the parent is restored", async () => {
    const parent = (await createContent(s.app.db, ctx, { type: "ArticlePage", locale: "en", name: "Trash Parent", parentId: null })).documentId;
    const child = (await createContent(s.app.db, ctx, { type: "ArticlePage", locale: "en", name: "Trash Child", parentId: parent })).documentId;

    await softDelete(s.app.db, ctx, child);
    await new Promise((r) => setTimeout(r, 10)); // Why: Restore tells the two sweeps apart by deletedAt, so their timestamps must differ.
    await softDelete(s.app.db, ctx, parent);

    await restoreContent(s.app.db, ctx, parent);

    const trashed = (await listTrash(s.app.db, ctx)).map((t) => t.documentId);
    expect(trashed).toContain(child);
    expect(trashed).not.toContain(parent);
  });
});
