import type { FastifyReply, FastifyRequest } from "fastify";
import type { Permission, SessionUser } from "@paperboy/shared";
import { type AccessContext, AppError, type Perspective, constantTimeEqual as ctEq } from "@paperboy/db";

const unauthenticated = () => new AppError(401, "unauthorized", "Authentication required");

export function userOf(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthenticated();
  return req.user;
}

export function accessCtxOf(req: FastifyRequest): AccessContext {
  if (!req.accessCtx) throw unauthenticated();
  return req.accessCtx;
}

export function sessionCsrfOf(req: FastifyRequest): string {
  if (!req.sessionCsrf) throw unauthenticated();
  return req.sessionCsrf;
}

const noDeliveryKey = (req: FastifyRequest) =>
  new Error(`${req.method} ${req.routeOptions.url ?? req.url} reads delivery content without the delivery-key preHandler`);

export function perspectiveOf(req: FastifyRequest): Perspective {
  if (!req.perspective) throw noDeliveryKey(req);
  return req.perspective;
}

export function deliverySiteOf(req: FastifyRequest): string {
  if (!req.deliverySiteId) throw noDeliveryKey(req);
  return req.deliverySiteId;
}

export async function requireAuth(req: FastifyRequest): Promise<void> {
  if (!req.user || !req.accessCtx) {
    throw unauthenticated();
  }
}

export function requirePermission(perm: Permission) {
  return async (req: FastifyRequest): Promise<void> => {
    await requireAuth(req);
    if (!accessCtxOf(req).permissions.includes(perm)) {
      throw new AppError(403, "forbidden", `Missing permission: ${perm}`);
    }
  };
}

export async function requireCsrf(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  await requireAuth(req);
  const header = req.headers["x-csrf-token"];
  const token = Array.isArray(header) ? header[0] : header;
  if (!token || !req.sessionCsrf || !ctEq(String(token), req.sessionCsrf)) {
    throw new AppError(403, "csrf_failed", "Invalid or missing CSRF token");
  }
  // Why: The same-origin case lets the admin work on any hostname; a request with neither Origin nor Referer must be refused.
  const allowed = req.server.corsOrigin;
  const host = req.headers.host;
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const refererOrigin = referer ? safeOrigin(referer) : null;
  const hostName = host?.split(":")[0]; // Why: Some proxies drop the port from the Host header.
  const matches = (o: string | null | undefined): boolean => {
    if (!o) return false;
    if (o === allowed) return true;
    if (!host) return false;
    const oh = safeHost(o);
    return oh === host || (!!oh && oh.split(":")[0] === hostName);
  };
  if (!matches(origin) && !matches(refererOrigin)) {
    throw new AppError(403, "bad_origin", "Missing or disallowed Origin/Referer");
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function safeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
