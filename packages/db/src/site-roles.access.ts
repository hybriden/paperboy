import { eq } from "drizzle-orm";
import type { Transaction } from "./client.js";
import { userRole } from "./schema.js";
import { type AccessContext, requirePermission } from "./scope.js";

export async function removeSiteRoles(tx: Transaction, ctx: AccessContext, siteId: string): Promise<void> {
  requirePermission(ctx, "user.manage");
  await tx.delete(userRole).where(eq(userRole.siteId, siteId));
}
