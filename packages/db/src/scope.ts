import { and, eq, isNull } from "drizzle-orm";
import type { Permission } from "@paperboy/shared";
import type { Database } from "./client.js";
import { Errors } from "./errors.js";
import { contentItem } from "./schema.js";

export interface AccessContext {
  userId: string;
  permissions: Permission[];
  siteId: string;
  siteWide: boolean;
  readSiteWide: boolean;
  sections: string[];
  via?: "mcp" | "agent" | "web";
}

export function requirePermission(ctx: AccessContext, perm: Permission): void {
  if (!ctx.permissions.includes(perm)) {
    throw Errors.forbidden(`Missing permission: ${perm}`);
  }
}

export async function loadAuthorized(
  db: Database,
  ctx: AccessContext,
  documentId: string,
  intent: "read" | "write" = "write",
): Promise<typeof contentItem.$inferSelect> {
  const rows = await db
    .select()
    .from(contentItem)
    .where(and(eq(contentItem.documentId, documentId), isNull(contentItem.deletedAt)))
    .limit(1);
  const item = rows[0];
  if (!item) throw Errors.notFound("Content");
  // Why: Reported as not found, so a caller cannot probe which ids exist in other sites.
  if (item.siteId !== ctx.siteId) throw Errors.notFound("Content");
  // Why: The default is the stricter check, so a caller that forgets the argument fails safe.
  const wide = intent === "read" ? ctx.readSiteWide : ctx.siteWide;
  if (!wide) {
    const section = item.sectionId ?? item.documentId;
    if (!ctx.sections.includes(section)) {
      throw Errors.forbidden("Out of scope for this content");
    }
  }
  return item;
}
