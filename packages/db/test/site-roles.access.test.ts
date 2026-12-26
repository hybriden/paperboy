import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApi, type Suite } from "../../../apps/api/test/helpers.js";
import { createSite, createUser, getAccessContext } from "../src/index.js";
import { removeSiteRoles } from "../src/site-roles.access.js";

describe("site-roles.access: removeSiteRoles", () => {
  let s: Suite;
  let adminId: string;
  let siteAdminId: string;
  let siteId: string;

  beforeAll(async () => {
    s = await setupApi();
    adminId = await createUser(s.app.db, { email: "every-site@paperboy.test", name: "Every", password: "Every!Passw0rd", roles: ["Admin"] });
    siteId = (await createSite(s.app.db, await getAccessContext(s.app.db, adminId), { slug: "brand-b", name: "Brand B", defaultLocale: "en" })).id;
    siteAdminId = await createUser(s.app.db, { email: "one-site@paperboy.test", name: "One", password: "OneSite!Passw0rd", roles: [], siteRoles: [{ siteId, role: "Admin" }] });
  });
  afterAll(() => s.app.close());

  const rolesIn = async (userId: string) => (await getAccessContext(s.app.db, userId, siteId)).permissions;

  it("refuses a one-site Admin, even for their own site, and removes nothing", async () => {
    const ctx = await getAccessContext(s.app.db, siteAdminId, siteId);
    await expect(s.app.db.transaction((tx) => removeSiteRoles(tx, ctx, siteId))).rejects.toMatchObject({ status: 403 });
    expect(await rolesIn(siteAdminId)).toContain("siteuser.manage");
  });

  it("lets an every-site Admin remove that site's roles, and no every-site role", async () => {
    const ctx = await getAccessContext(s.app.db, adminId, siteId);
    await s.app.db.transaction((tx) => removeSiteRoles(tx, ctx, siteId));
    expect(await rolesIn(siteAdminId)).toEqual([]);
    expect(await rolesIn(adminId)).toContain("user.manage");
  });
});
