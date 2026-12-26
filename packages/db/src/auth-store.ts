import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { INSTANCE_PERMISSIONS, type Permission, ROLE_PERMISSIONS, RoleName, type SessionUser } from "@paperboy/shared";
import argon2 from "argon2";
import { and, asc, desc, eq, gte, isNull, like, lte, ne, or, sql } from "drizzle-orm";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { revokeUserGrants } from "./oauth-grants.access.js";
import { hashPassword } from "./password-hash.js";
import { auditLog, DEFAULT_SITE_ID, deliveryKey, session, site, userRole, users, userScope } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";
import {
  decryptSecret,
  encryptSecret,
  generateBackupCodes,
  generateSecret,
  hashBackupCode,
  matchTotpStep,
  totpUri,
  verifyBackupCode,
  verifyTotp,
} from "./totp.js";

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

// Why: The guess is counted before it is checked, in one UPDATE, or a parallel burst gets more guesses than the lockout allows.
async function reserveAuthAttempt(db: Database, userId: string): Promise<boolean> {
  const expired = sql`(${users.lockedUntil} is not null and ${users.lockedUntil} <= now())`;
  const count = sql`(case when ${expired} then 1 else ${users.failedAttempts} + 1 end)`;
  const reserved = await db
    .update(users)
    .set({
      failedAttempts: count,
      lockedUntil: sql`case when ${count} >= ${MAX_FAILED} then now() + (${LOCK_MINUTES} * interval '1 minute')
        when ${expired} then null else ${users.lockedUntil} end`,
    })
    .where(and(eq(users.id, userId), or(isNull(users.lockedUntil), lte(users.lockedUntil, sql`now()`))))
    .returning({ id: users.id });
  return reserved.length > 0;
}

async function clearFailedAuth(db: Database, userId: string): Promise<void> {
  await db.update(users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(users.id, userId));
}
export const SESSION_ABSOLUTE_HOURS = 24 * 30;
const SESSION_IDLE_MINUTES = 60 * 24 * 30;
const SESSION_SLIDE_STEP_MS = 60_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export async function verifyLogin(db: Database, email: string, password: string): Promise<string> {
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const user = rows[0];
  const generic = Errors.unauthorized("Invalid email or password");

  if (!user) {
    // Why: An unknown address must take as long as a wrong password, or the timing reveals which accounts exist.
    await hashPassword(password).catch(() => undefined);
    throw generic;
  }
  if (!(await reserveAuthAttempt(db, user.id))) {
    // Why: Neither the error nor the timing may show that the account is locked, or it reveals which accounts exist.
    await argon2.verify(user.passwordHash, password).catch(() => false);
    throw generic;
  }

  const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
  if (!ok) throw generic;

  await clearFailedAuth(db, user.id);
  return user.id;
}

export async function adminUnlockUser(db: Database, ctx: AccessContext, userId: string): Promise<void> {
  requirePermission(ctx, "user.manage");
  const done = await db.update(users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(users.id, userId)).returning({ id: users.id });
  if (!done[0]) throw Errors.notFound("User");
}

// Why: Shares the login lockout, or someone holding a session could brute-force the password here.
export async function verifyReauth(db: Database, userId: string, password: string): Promise<void> {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  const generic = Errors.unauthorized("Current password is incorrect");
  if (!user) throw generic;
  if (!(await reserveAuthAttempt(db, user.id))) {
    await argon2.verify(user.passwordHash, password).catch(() => false);
    throw generic;
  }
  const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
  if (!ok) throw generic;
  await clearFailedAuth(db, user.id);
}

export async function changePassword(
  db: Database,
  userId: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  if (newPassword.length < 10) throw Errors.badRequest("New password must be at least 10 characters");
  await verifyReauth(db, userId, oldPassword);
  const passwordHash = await hashPassword(newPassword);
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
  await evictOtherSessions(db, userId);
}

interface Grants {
  roleRows: Array<{ role: RoleName; siteId: string | null }>;
  scopeRows: Array<{ sectionId: string; siteId: string }>;
  siteIds: string[];
}
async function loadGrants(db: Database, userId: string): Promise<Grants> {
  const [roleRows, scopeRows, sites] = await Promise.all([
    db.select({ role: userRole.role, siteId: userRole.siteId }).from(userRole).where(eq(userRole.userId, userId)),
    db.select({ sectionId: userScope.sectionId, siteId: userScope.siteId }).from(userScope).where(eq(userScope.userId, userId)),
    db.select({ id: site.id }).from(site).orderBy(asc(site.createdAt), asc(site.slug)),
  ]);
  return { roleRows, scopeRows, siteIds: sites.map((r) => r.id) };
}

function openSitesOf(g: Grants): string[] | "all" {
  if (g.roleRows.some((r) => r.siteId === null)) return "all";
  const held = new Set(g.roleRows.map((r) => r.siteId));
  return g.siteIds.filter((id) => held.has(id));
}

function rolesIn(g: Grants, siteId: string): Array<{ role: RoleName; everySite: boolean }> {
  return g.roleRows.filter((r) => r.siteId === null || r.siteId === siteId).map((r) => ({ role: r.role, everySite: r.siteId === null }));
}

function homeSiteId(g: Grants): string {
  const ids = openSitesOf(g);
  if (ids !== "all" && !ids.includes(DEFAULT_SITE_ID)) {
    const [first] = ids;
    if (first !== undefined) return first;
  }
  if (!g.siteIds.includes(DEFAULT_SITE_ID)) throw Errors.notFound("Default site");
  return DEFAULT_SITE_ID;
}

export async function getAccessContext(
  db: Database,
  userId: string,
  activeSiteId?: string,
): Promise<AccessContext> {
  return accessContextFrom(userId, await loadGrants(db, userId), activeSiteId);
}

function accessContextFrom(userId: string, g: Grants, activeSiteId?: string): AccessContext {
  const siteId = activeSiteId ?? homeSiteId(g);
  const grants = rolesIn(g, siteId);
  const roles = grants.map((g) => g.role);
  const permissions = new Set<Permission>();
  for (const g of grants) {
    for (const p of ROLE_PERMISSIONS[g.role] ?? []) {
      if (g.everySite || !INSTANCE_PERMISSIONS.includes(p)) permissions.add(p);
    }
  }
  // Why: Viewer widens reading only: counted as site-wide write, an Author who is also Viewer could write anywhere.
  const siteWide = roles.some((r) => r === "Admin" || r === "Editor");
  const readSiteWide = siteWide || roles.includes("Viewer");
  return {
    userId,
    permissions: [...permissions],
    siteId,
    siteWide,
    readSiteWide,
    sections: g.scopeRows.filter((s) => s.siteId === siteId).map((s) => s.sectionId),
  };
}

async function loadUser(db: Database, userId: string) {
  const rows = await db.select({ id: users.id, email: users.email, name: users.name, totpEnabled: users.totpEnabled }).from(users).where(eq(users.id, userId)).limit(1);
  if (!rows[0]) throw Errors.unauthorized();
  return rows[0];
}
function sessionUserFrom(user: Awaited<ReturnType<typeof loadUser>>, g: Grants, ctx: AccessContext): SessionUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roles: [...new Set(rolesIn(g, ctx.siteId).map((r) => r.role))],
    permissions: ctx.permissions,
    mfaEnabled: user.totpEnabled,
  };
}

export async function getSessionUser(db: Database, userId: string, activeSiteId?: string): Promise<SessionUser> {
  const [user, g] = await Promise.all([loadUser(db, userId), loadGrants(db, userId)]);
  return sessionUserFrom(user, g, accessContextFrom(userId, g, activeSiteId));
}

export async function resolveSessionRequest(
  db: Database,
  token: string,
  siteHeader: string | undefined,
): Promise<{ userId: string; csrfToken: string; user: SessionUser; accessCtx: AccessContext } | null> {
  const sess = await readSession(db, token);
  if (!sess) return null;
  const [user, g] = await Promise.all([loadUser(db, sess.userId), loadGrants(db, sess.userId)]);
  const open = openSitesOf(g);
  const activeSiteId = siteHeader && g.siteIds.includes(siteHeader) && (open === "all" || open.includes(siteHeader)) ? siteHeader : undefined;
  const accessCtx = accessContextFrom(sess.userId, g, activeSiteId);
  return { ...sess, user: sessionUserFrom(user, g, accessCtx), accessCtx };
}

export async function findLoginMethod(db: Database, email: string): Promise<{ userId: string; totpEnabled: boolean } | null> {
  const rows = await db.select({ id: users.id, totp: users.totpEnabled }).from(users).where(eq(users.email, email)).limit(1);
  const row = rows[0];
  return row ? { userId: row.id, totpEnabled: Boolean(row.totp) } : null;
}

export async function getMfaStatus(db: Database, userId: string): Promise<{ enabled: boolean; backupCodesRemaining: number }> {
  const rows = await db.select({ enabled: users.totpEnabled, codes: users.backupCodes }).from(users).where(eq(users.id, userId)).limit(1);
  const row = rows[0];
  return { enabled: Boolean(row?.enabled), backupCodesRemaining: Array.isArray(row?.codes) ? row.codes.length : 0 };
}

export async function beginTotpSetup(db: Database, userId: string): Promise<{ secret: string; uri: string }> {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user) throw Errors.unauthorized();
  if (user.totpEnabled) throw Errors.conflict("Two-factor is already enabled");
  const secret = generateSecret();
  await db.update(users).set({ totpSecret: encryptSecret(secret, "totp"), totpEnabled: false }).where(eq(users.id, userId));
  return { secret, uri: totpUri(secret, user.email) };
}

// Why: OAuth connections go too: one approved from a stolen session would otherwise keep its never-expiring refresh token.
async function evictOtherSessions(db: Database, userId: string, keepToken?: string | null): Promise<void> {
  if (keepToken) {
    await db.delete(session).where(and(eq(session.userId, userId), ne(session.id, sha256(keepToken))));
  } else {
    await db.delete(session).where(eq(session.userId, userId));
  }
  await revokeUserGrants(db, userId);
}

// Why: Without the password, a stolen session could enrol its own authenticator and lock the owner out for good.
export async function enableTotp(db: Database, userId: string, code: string, password: string, keepSessionToken?: string | null): Promise<{ backupCodes: string[] }> {
  await verifyReauth(db, userId, password);
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user?.totpSecret) throw Errors.badRequest("Start 2FA setup first");
  if (!verifyTotp(decryptSecret(user.totpSecret, "totp"), code)) throw Errors.unauthorized("Invalid code");
  const codes = generateBackupCodes();
  const hashed = await Promise.all(codes.map(hashBackupCode));
  await db.update(users).set({ totpEnabled: true, backupCodes: hashed }).where(eq(users.id, userId));
  await evictOtherSessions(db, userId, keepSessionToken);
  return { backupCodes: codes };
}

export async function disableTotp(db: Database, userId: string, password: string, keepSessionToken?: string | null): Promise<void> {
  await verifyReauth(db, userId, password);
  await db.update(users).set({ totpSecret: null, totpEnabled: false, backupCodes: null }).where(eq(users.id, userId));
  await evictOtherSessions(db, userId, keepSessionToken);
}

export async function verifySecondFactor(db: Database, userId: string, code: string): Promise<boolean> {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user?.totpEnabled || !user.totpSecret) return false;
  if (!(await reserveAuthAttempt(db, userId))) return false;

  const clearLock = { failedAttempts: 0, lockedUntil: null };
  const step = matchTotpStep(decryptSecret(user.totpSecret, "totp"), code);
  if (step !== null) {
    if (user.lastTotpStep != null && step <= user.lastTotpStep) return false;
    await db.update(users).set({ ...clearLock, lastTotpStep: step }).where(eq(users.id, userId));
    return true;
  }
  const hashes = Array.isArray(user.backupCodes) ? user.backupCodes : [];
  const used = await verifyBackupCode(code, hashes);
  if (used) {
    await db.update(users).set({ ...clearLock, backupCodes: hashes.filter((h) => h !== used) }).where(eq(users.id, userId));
    return true;
  }
  return false;
}

export async function createSession(
  db: Database,
  userId: string,
): Promise<{ token: string; csrfToken: string }> {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const now = Date.now();
  await db.insert(session).values({
    id: sha256(token),
    userId,
    csrfToken,
    expiresAt: new Date(now + SESSION_ABSOLUTE_HOURS * 3600_000),
    idleExpiresAt: new Date(now + SESSION_IDLE_MINUTES * 60_000),
  });
  return { token, csrfToken };
}

export async function readSession(
  db: Database,
  token: string,
): Promise<{ userId: string; csrfToken: string } | null> {
  const id = sha256(token);
  const now = new Date();
  const slid = new Date(now.getTime() + SESSION_IDLE_MINUTES * 60_000);
  const rows = await db.execute<{ user_id: string; csrf_token: string }>(sql`
    WITH live AS (
      SELECT user_id, csrf_token FROM session
      WHERE id = ${id} AND expires_at >= ${now.toISOString()}::timestamptz AND idle_expires_at >= ${now.toISOString()}::timestamptz
    ), slide AS (
      UPDATE session SET idle_expires_at = ${slid.toISOString()}::timestamptz
      WHERE id = ${id} AND idle_expires_at < ${new Date(slid.getTime() - SESSION_SLIDE_STEP_MS).toISOString()}::timestamptz AND EXISTS (SELECT 1 FROM live)
    )
    SELECT user_id, csrf_token FROM live`);
  if (rows[0]) return { userId: rows[0].user_id, csrfToken: rows[0].csrf_token };
  await db.delete(session).where(eq(session.id, id));
  return null;
}

export async function destroySession(db: Database, token: string): Promise<void> {
  await db.delete(session).where(eq(session.id, sha256(token)));
}

export async function createDeliveryKey(
  db: Database,
  ctx: AccessContext,
  name: string,
  type: "public" | "preview",
): Promise<{ key: string }> {
  requirePermission(ctx, "deliverykey.manage");
  const prefix = type === "public" ? "pk_live_" : "prv_";
  const secret = randomBytes(32).toString("base64url");
  const key = `${prefix}${secret}`;
  await db.insert(deliveryKey).values({ name, keyHash: sha256(key), keyPrefix: prefix, type, siteId: ctx.siteId });
  return { key };
}

export async function listDeliveryKeys(db: Database, ctx: AccessContext) {
  requirePermission(ctx, "deliverykey.manage");
  const rows = await db
    .select()
    .from(deliveryKey)
    .where(eq(deliveryKey.siteId, ctx.siteId))
    .orderBy(desc(deliveryKey.id));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    keyPrefix: r.keyPrefix,
    type: r.type,
    createdAt: r.createdAt.toISOString(),
    revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
  }));
}

export async function revokeDeliveryKey(db: Database, ctx: AccessContext, id: number): Promise<void> {
  requirePermission(ctx, "deliverykey.manage");
  const updated = await db
    .update(deliveryKey)
    .set({ revokedAt: new Date() })
    .where(and(eq(deliveryKey.id, id), eq(deliveryKey.siteId, ctx.siteId)))
    .returning({ id: deliveryKey.id });
  if (!updated[0]) throw Errors.notFound("Delivery key");
}

export async function renameDeliveryKey(db: Database, ctx: AccessContext, id: number, name: string): Promise<void> {
  requirePermission(ctx, "deliverykey.manage");
  const updated = await db
    .update(deliveryKey)
    .set({ name })
    .where(and(eq(deliveryKey.id, id), eq(deliveryKey.siteId, ctx.siteId)))
    .returning({ id: deliveryKey.id });
  if (!updated[0]) throw Errors.notFound("Delivery key");
}

export async function verifyDeliveryKey(
  db: Database,
  key: string,
): Promise<{ type: "public" | "preview"; siteId: string } | null> {
  const resolved = await verifyDeliveryKeyWithEpoch(db, key);
  return resolved && { type: resolved.type, siteId: resolved.siteId };
}

export async function verifyDeliveryKeyWithEpoch(
  db: Database,
  key: string,
): Promise<{ type: "public" | "preview"; siteId: string; epoch: string } | null> {
  if (!key) return null;
  const rows = await db
    .select({
      type: deliveryKey.type,
      siteId: deliveryKey.siteId,
      revokedAt: deliveryKey.revokedAt,
      epoch: sql<string>`(SELECT last_value FROM delivery_epoch)::text`,
    })
    .from(deliveryKey)
    .where(eq(deliveryKey.keyHash, sha256(key)))
    .limit(1);
  const row = rows[0];
  if (!row || row.revokedAt) return null;
  return { type: row.type, siteId: row.siteId, epoch: row.epoch };
}

export async function runSessionRetention(db: Database, now: Date = new Date()): Promise<{ deleted: number }> {
  const res = await db.delete(session).where(lte(session.expiresAt, now)).returning({ id: session.id });
  return { deleted: res.length };
}

export async function runAuditRetention(db: Database, days: number, now: Date = new Date()): Promise<{ deleted: number }> {
  if (!days || days <= 0) return { deleted: 0 };
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const res = await db.delete(auditLog).where(lte(auditLog.ts, cutoff)).returning({ id: auditLog.id });
  return { deleted: res.length };
}

// Why: Filed under no site, so a one-site Admin's log never shows sign-ins, tokens or the shared model.
const INSTANCE_ACTIONS = /^(auth|contenttype|type_template|locale|mcptoken|mcp\.oauth)\.|^site\.(create|rename|delete|ai_config|stock_config|agent_review|mail_config)$/;

export async function audit(
  db: Database,
  entry: {
    siteId?: string | null;
    actorUserId?: string | null;
    action: string;
    documentId?: string | null;
    locale?: string | null;
    ip?: string | null;
    detail?: unknown;
  },
): Promise<void> {
  await db.insert(auditLog).values({
    siteId: INSTANCE_ACTIONS.test(entry.action) ? null : (entry.siteId ?? null),
    actorUserId: entry.actorUserId ?? null,
    action: entry.action,
    documentId: entry.documentId ?? null,
    locale: entry.locale ?? null,
    ip: entry.ip ?? null,
    detail: (entry.detail ?? null),
  });
}

export async function listAudit(
  db: Database,
  ctx: AccessContext,
  opts: {
    limit?: number;
    before?: number;
    action?: string;
    actorUserId?: string;
    documentId?: string;
    from?: string;
    to?: string;
  } = {},
) {
  requirePermission(ctx, "audit.read");
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const conds = [];
  if (!ctx.permissions.includes("user.manage")) conds.push(eq(auditLog.siteId, ctx.siteId));
  if (opts.before) conds.push(sql`${auditLog.id} < ${opts.before}`);
    // Why: Wildcards are escaped, not stripped: stripping "_" made actions like type_template.create impossible to filter.
    if (opts.action) conds.push(like(auditLog.action, `${opts.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
  if (opts.actorUserId) conds.push(eq(auditLog.actorUserId, opts.actorUserId));
  if (opts.documentId) conds.push(eq(auditLog.documentId, opts.documentId));
  const from = opts.from ? new Date(opts.from) : null;
  if (from && !Number.isNaN(+from)) conds.push(gte(auditLog.ts, from));
  const to = opts.to ? new Date(opts.to) : null;
  if (to && !Number.isNaN(+to)) conds.push(lte(auditLog.ts, to));
  const where = conds.length ? and(...conds) : undefined;
  const rows = await db
    .select({
      id: auditLog.id,
      ts: auditLog.ts,
      actorUserId: auditLog.actorUserId,
      actorName: users.name,
      action: auditLog.action,
      documentId: auditLog.documentId,
      locale: auditLog.locale,
      ip: auditLog.ip,
      detail: auditLog.detail,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(where)
    .orderBy(desc(auditLog.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    ts: r.ts.toISOString(),
    actorUserId: r.actorUserId,
    actorName: r.actorName,
    action: r.action,
    documentId: r.documentId,
    locale: r.locale,
    ip: r.ip,
    detail: r.detail,
  }));
}

export { adminCreateUser, adminDeleteUser, adminUpdateUser, createUser, listUsers, type ManagedUser } from "./users.access.js";
