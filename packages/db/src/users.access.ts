import { RoleName } from "@paperboy/shared";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { hashPassword } from "./password-hash.js";
import { contentItem, DEFAULT_SITE_ID, session, userRole, users, userScope } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import { getSiteById } from "./sites.js";

// Why: The scope must carry the section's own site: the column default would silently hide it in any other site.
async function sectionSiteId(db: Database, sectionId: string): Promise<string> {
  const rows = await db
    .select({ siteId: contentItem.siteId })
    .from(contentItem)
    .where(eq(contentItem.documentId, sectionId))
    .limit(1);
  return rows[0]?.siteId ?? DEFAULT_SITE_ID;
}

export async function createUser(
  db: Database,
  input: {
    email: string;
    name: string;
    password: string;
    roles: RoleName[];
    sections?: string[];
    siteRoles?: Array<{ siteId: string; role: RoleName }>;
  },
): Promise<string> {
  const id = nanoid(16);
  const passwordHash = await hashPassword(input.password);
  await db.insert(users).values({ id, email: input.email, name: input.name, passwordHash });
  for (const role of input.roles) {
    await db.insert(userRole).values({ userId: id, role }).onConflictDoNothing();
  }
  for (const g of input.siteRoles ?? []) {
    await db.insert(userRole).values({ userId: id, role: g.role, siteId: g.siteId }).onConflictDoNothing();
  }
  for (const sectionId of input.sections ?? []) {
    const siteId = await sectionSiteId(db, sectionId);
    await db.insert(userScope).values({ userId: id, sectionId, siteId }).onConflictDoNothing();
  }
  return id;
}

export interface ManagedUser {
  id: string;
  email: string;
  name: string;
  roles: RoleName[];
  siteRoles: Array<{ siteId: string; role: RoleName }>;
  sections: string[];
  locked: boolean;
  createdAt: string;
}

function userAdminReach(ctx: AccessContext): "instance" | "site" {
  if (ctx.permissions.includes("user.manage")) return "instance";
  requirePermission(ctx, "siteuser.manage");
  return "site";
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Why: Take the lock first and count after the write, or two Admins demoting each other at once both pass.
async function guardLastAdmin(tx: Tx, message: string): Promise<{ check: () => Promise<void> }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('paperboy:every-site-admins'))`);
  return {
    check: async () => {
      const left = await tx.select({ userId: userRole.userId }).from(userRole).where(and(eq(userRole.role, "Admin"), isNull(userRole.siteId))).limit(1);
      if (!left[0]) throw Errors.conflict(message);
    },
  };
}

async function assertSitesExist(db: Database, siteIds: string[]): Promise<void> {
  for (const id of new Set(siteIds)) {
    if (!(await getSiteById(db, id))) throw Errors.badRequest(`Unknown site '${id}' in siteRoles — use a site id from GET /manage/sites`);
  }
}

async function assertSectionsInSite(db: Database, siteId: string, sections: string[] | undefined): Promise<void> {
  for (const sectionId of sections ?? []) {
    if ((await sectionSiteId(db, sectionId)) !== siteId) throw Errors.badRequest(`Section '${sectionId}' is not in this site`);
  }
}

export async function listUsers(db: Database, ctx: AccessContext): Promise<ManagedUser[]> {
  const reach = userAdminReach(ctx);
  const rows = await db.select().from(users).orderBy(asc(users.createdAt));
  const roleRows = await db.select().from(userRole);
  const scopeRows = await db.select().from(userScope);
  const now = new Date();
  const shown = (siteId: string | null) => reach === "instance" || siteId === ctx.siteId;
  const visible = reach === "instance" ? rows : rows.filter((u) => roleRows.some((r) => r.userId === u.id && r.siteId === ctx.siteId));
  return visible.map((u) => {
    const mine = roleRows.filter((r) => r.userId === u.id);
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      roles: mine.filter((r) => r.siteId === null).map((r) => r.role),
      siteRoles: mine.flatMap((r) => (r.siteId !== null && shown(r.siteId) ? [{ siteId: r.siteId, role: r.role }] : [])),
      sections: scopeRows.filter((s) => s.userId === u.id && shown(s.siteId)).map((s) => s.sectionId),
      locked: Boolean(u.lockedUntil && u.lockedUntil > now),
      createdAt: u.createdAt.toISOString(),
    };
  });
}

export async function adminCreateUser(
  db: Database,
  ctx: AccessContext,
  input: { email: string; name: string; password?: string; roles: RoleName[]; sections?: string[]; siteRoles?: Array<{ siteId: string; role: RoleName }> },
): Promise<string> {
  const reach = userAdminReach(ctx);
  for (const r of input.roles) RoleName.parse(r);
  const existing = (await db.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1))[0];
  if (reach === "site") {
    if (input.siteRoles?.length) throw Errors.forbidden("A site Admin grants roles in this site only — send them as roles");
    await assertSectionsInSite(db, ctx.siteId, input.sections);
    if (existing) {
      if (input.password) throw Errors.conflict("That email already has an account. Leave the password empty to add them to this site.");
      for (const role of input.roles) await db.insert(userRole).values({ userId: existing.id, role, siteId: ctx.siteId }).onConflictDoNothing();
      for (const sectionId of input.sections ?? []) await db.insert(userScope).values({ userId: existing.id, sectionId, siteId: ctx.siteId }).onConflictDoNothing();
      return existing.id;
    }
  }
  if (!input.password || input.password.length < 10) throw Errors.badRequest("Password must be at least 10 characters");
  if (existing) throw Errors.conflict("A user with that email already exists");
  if (reach === "site") {
    return createUser(db, { ...input, password: input.password, roles: [], siteRoles: input.roles.map((role) => ({ siteId: ctx.siteId, role })) });
  }
  for (const g of input.siteRoles ?? []) RoleName.parse(g.role);
  await assertSitesExist(db, (input.siteRoles ?? []).map((g) => g.siteId));
  return createUser(db, { ...input, password: input.password });
}

export async function adminUpdateUser(
  db: Database,
  ctx: AccessContext,
  userId: string,
  input: { name?: string; email?: string; roles?: RoleName[]; sections?: string[]; siteRoles?: Array<{ siteId: string; role: RoleName }> },
): Promise<void> {
  const reach = userAdminReach(ctx);
  const target = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const current = target[0];
  if (!current) throw Errors.notFound("User");
  if (input.roles) for (const r of input.roles) RoleName.parse(r);
  if (reach === "site") return updateSiteMember(db, ctx, current, input);
  for (const g of input.siteRoles ?? []) RoleName.parse(g.role);
  if (input.siteRoles) await assertSitesExist(db, input.siteRoles.map((g) => g.siteId));

  const email = input.email?.trim();
  const emailChanged = !!email && email !== current.email;
  if (emailChanged) {
    const taken = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (taken[0]) throw Errors.conflict("That email is already in use");
  }

  const scopeSites = new Map<string, string>();
  if (input.sections) {
    for (const sectionId of input.sections) scopeSites.set(sectionId, await sectionSiteId(db, sectionId));
  }
  await db.transaction(async (tx) => {
    // Why: Taken before any row lock: a user delete takes the lock and then the row, so the reverse order can deadlock.
    const everySite = input.roles ? { roles: input.roles, guard: await guardLastAdmin(tx, "Cannot remove the last administrator") } : null;
    if (input.name !== undefined) await tx.update(users).set({ name: input.name }).where(eq(users.id, userId));
    if (emailChanged) await tx.update(users).set({ email }).where(eq(users.id, userId));
    if (everySite) {
      await tx.delete(userRole).where(and(eq(userRole.userId, userId), isNull(userRole.siteId)));
      for (const role of everySite.roles) await tx.insert(userRole).values({ userId, role }).onConflictDoNothing();
      await everySite.guard.check();
    }
    if (input.siteRoles) {
      await tx.delete(userRole).where(and(eq(userRole.userId, userId), isNotNull(userRole.siteId)));
      for (const g of input.siteRoles) await tx.insert(userRole).values({ userId, role: g.role, siteId: g.siteId }).onConflictDoNothing();
    }
    if (input.sections) {
      await tx.delete(userScope).where(eq(userScope.userId, userId));
      for (const sectionId of input.sections) {
        await tx
          .insert(userScope)
          .values({ userId, sectionId, siteId: scopeSites.get(sectionId) ?? DEFAULT_SITE_ID })
          .onConflictDoNothing();
      }
    }
  });
}

async function updateSiteMember(
  db: Database,
  ctx: AccessContext,
  current: typeof users.$inferSelect,
  input: { name?: string; email?: string; roles?: RoleName[]; sections?: string[]; siteRoles?: unknown[] },
): Promise<void> {
  const touchesAccount = (input.name !== undefined && input.name !== current.name) || (input.email !== undefined && input.email.trim() !== current.email);
  if (touchesAccount || input.siteRoles) {
    throw Errors.forbidden("A site Admin can only change the roles and sections a user holds in this site — ask an every-site Admin to change the account");
  }
  const userId = current.id;
  const member = await db.select().from(userRole).where(and(eq(userRole.userId, userId), eq(userRole.siteId, ctx.siteId))).limit(1);
  if (!member[0]) throw Errors.notFound("User");
  await assertSectionsInSite(db, ctx.siteId, input.sections);
  await db.transaction(async (tx) => {
    if (input.roles) {
      await tx.delete(userRole).where(and(eq(userRole.userId, userId), eq(userRole.siteId, ctx.siteId)));
      for (const role of input.roles) await tx.insert(userRole).values({ userId, role, siteId: ctx.siteId }).onConflictDoNothing();
    }
    if (input.sections) {
      await tx.delete(userScope).where(and(eq(userScope.userId, userId), eq(userScope.siteId, ctx.siteId)));
      for (const sectionId of input.sections) await tx.insert(userScope).values({ userId, sectionId, siteId: ctx.siteId }).onConflictDoNothing();
    }
  });
}

export async function adminDeleteUser(db: Database, ctx: AccessContext, userId: string): Promise<void> {
  requirePermission(ctx, "user.manage");
  if (userId === ctx.userId) throw Errors.conflict("You cannot delete your own account");
  await db.transaction(async (tx) => {
    const guard = await guardLastAdmin(tx, "Cannot delete the last administrator");
    await tx.delete(userRole).where(eq(userRole.userId, userId));
    await guard.check();
    await tx.delete(userScope).where(eq(userScope.userId, userId));
    await tx.delete(session).where(eq(session.userId, userId));
    await tx.delete(users).where(eq(users.id, userId));
  });
}
