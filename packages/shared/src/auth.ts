import { z } from "zod";

export const RoleName = z.enum(["Admin", "Editor", "Author", "Viewer"]);
export type RoleName = z.infer<typeof RoleName>;

export const Permission = z.enum([
  "content.read",
  "content.create",
  "content.update",
  "content.delete",
  "content.publish",
  "contenttype.manage",
  "user.manage",
  "deliverykey.manage",
  "webhook.manage",
  "audit.read",
  "submission.read",
  "submission.manage",
  "site.manage",
  "siteuser.manage",
]);
export type Permission = z.infer<typeof Permission>;

export const ROLE_PERMISSIONS: Record<RoleName, Permission[]> = {
  Admin: [
    "content.read",
    "content.create",
    "content.update",
    "content.delete",
    "content.publish",
    "contenttype.manage",
    "user.manage",
    "deliverykey.manage",
    "webhook.manage",
    "audit.read",
    "submission.read",
    "submission.manage",
    "site.manage",
    "siteuser.manage",
  ],
  Editor: [
    "content.read",
    "content.create",
    "content.update",
    "content.delete",
    "content.publish",
    "submission.read",
    "submission.manage",
  ],
  // Why: Author and Viewer are left out on purpose, because submissions are visitors' personal data.
  Author: ["content.read", "content.create", "content.update"],
  Viewer: ["content.read"],
};

// Why: A role held in one site never grants these, or its Admin could change every other site.
export const INSTANCE_PERMISSIONS: Permission[] = ["user.manage", "contenttype.manage"];

export const RoleGrant = z.object({ role: RoleName, siteId: z.string().nullable() });
export type RoleGrant = z.infer<typeof RoleGrant>;

export const LoginRequest = z.object({
  email: z.string().check(z.email()),
  password: z.string().min(1).max(200).optional(),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const SessionUser = z.object({
  id: z.string(),
  email: z.string().check(z.email()),
  name: z.string(),
  roles: z.array(RoleName),
  permissions: z.array(Permission),
  mfaEnabled: z.boolean().default(false),
});
export type SessionUser = z.infer<typeof SessionUser>;
