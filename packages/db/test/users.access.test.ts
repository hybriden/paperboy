import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupApi, type Suite } from "../../../apps/api/test/helpers.js";
import { type AccessContext, createSite, getAccessContext } from "../src/index.js";
import { adminCreateUser, adminDeleteUser, adminUpdateUser, createUser, listUsers } from "../src/users.access.js";

const PASSWORD = "Str0ng!Passw0rd";
const FORBIDDEN = { status: 403 };

describe("users.access", () => {
  let s: Suite;
  let n = 0;
  let siteId: string;
  let adminId: string;
  let admin: AccessContext;
  let siteAdmin: AccessContext;
  let editor: AccessContext;
  let targetId: string;

  const email = () => `user-${++n}@paperboy.test`;
  const make = (roles: Parameters<typeof createUser>[1]["roles"], siteRoles: Parameters<typeof createUser>[1]["siteRoles"] = []) =>
    createUser(s.app.db, { email: email(), name: "Test", password: PASSWORD, roles, siteRoles });
  const access = (id: string, site?: string) => getAccessContext(s.app.db, id, site);

  beforeAll(async () => {
    s = await setupApi();
    adminId = await make(["Admin"]);
    admin = await access(adminId);
    siteId = (await createSite(s.app.db, admin, { slug: "brand-b", name: "Brand B", defaultLocale: "en" })).id;
    siteAdmin = await access(await make([], [{ siteId, role: "Admin" }]), siteId);
    editor = await access(await make(["Editor"]));
  });
  beforeEach(async () => {
    targetId = await make(["Viewer"]);
  });
  afterAll(() => s.app.close());

  it("createUser grants exactly the roles it was given, and only in the site they name", async () => {
    const id = await make([], [{ siteId, role: "Editor" }]);
    expect((await access(id, siteId)).permissions).toContain("content.publish");
    expect((await access(id, "site_default")).permissions).toEqual([]);
    expect((await access(await make([]))).permissions).toEqual([]);
  });

  it("listUsers shows an every-site Admin everyone, a one-site Admin only their members, others nothing", async () => {
    expect((await listUsers(s.app.db, admin)).map((u) => u.id)).toEqual(expect.arrayContaining([adminId, targetId, siteAdmin.userId]));
    const members = (await listUsers(s.app.db, siteAdmin)).map((u) => u.id);
    expect(members).toContain(siteAdmin.userId);
    expect(members).not.toContain(targetId);
    await expect(listUsers(s.app.db, editor)).rejects.toMatchObject(FORBIDDEN);
  });

  it("adminCreateUser lets an Admin grant roles, and refuses everyone else", async () => {
    const id = await adminCreateUser(s.app.db, admin, { email: email(), name: "New", password: PASSWORD, roles: ["Editor"] });
    expect((await access(id)).permissions).toContain("content.publish");
    const refused = email();
    await expect(adminCreateUser(s.app.db, editor, { email: refused, name: "No", password: PASSWORD, roles: ["Admin"] })).rejects.toMatchObject(FORBIDDEN);
    expect((await listUsers(s.app.db, admin)).map((u) => u.email)).not.toContain(refused);
  });

  it("adminCreateUser keeps a one-site Admin's grants inside their site", async () => {
    const id = await adminCreateUser(s.app.db, siteAdmin, { email: email(), name: "Member", password: PASSWORD, roles: ["Admin"] });
    expect((await access(id, siteId)).permissions).toContain("siteuser.manage");
    expect((await access(id, "site_default")).permissions).toEqual([]);
    const elsewhere = { email: email(), name: "No", password: PASSWORD, roles: [], siteRoles: [{ siteId: "site_default", role: "Admin" as const }] };
    await expect(adminCreateUser(s.app.db, siteAdmin, elsewhere)).rejects.toMatchObject(FORBIDDEN);
  });

  it("adminUpdateUser lets an Admin change roles, and nobody raise their own", async () => {
    await adminUpdateUser(s.app.db, admin, targetId, { roles: ["Editor"] });
    expect((await access(targetId)).permissions).toContain("content.publish");
    await expect(adminUpdateUser(s.app.db, editor, editor.userId, { roles: ["Admin"] })).rejects.toMatchObject(FORBIDDEN);
    expect((await access(editor.userId)).permissions).not.toContain("user.manage");
  });

  it("adminUpdateUser hides users outside a one-site Admin's site and refuses account changes", async () => {
    await expect(adminUpdateUser(s.app.db, siteAdmin, targetId, { roles: ["Admin"] })).rejects.toMatchObject({ status: 404 });
    const memberId = await make([], [{ siteId, role: "Viewer" }]);
    await adminUpdateUser(s.app.db, siteAdmin, memberId, { roles: ["Editor"] });
    expect((await access(memberId, siteId)).permissions).toContain("content.publish");
    await expect(adminUpdateUser(s.app.db, siteAdmin, memberId, { email: email() })).rejects.toMatchObject(FORBIDDEN);
  });

  it("adminDeleteUser removes the user for an every-site Admin and refuses the rest", async () => {
    for (const ctx of [editor, siteAdmin]) await expect(adminDeleteUser(s.app.db, ctx, targetId)).rejects.toMatchObject(FORBIDDEN);
    expect((await listUsers(s.app.db, admin)).map((u) => u.id)).toContain(targetId);
    await adminDeleteUser(s.app.db, admin, targetId);
    expect((await listUsers(s.app.db, admin)).map((u) => u.id)).not.toContain(targetId);
  });
});
