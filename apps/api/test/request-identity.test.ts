import type { FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadEnv } from "../src/env.js";
import { accessCtxOf, deliverySiteOf, perspectiveOf, sessionCsrfOf, userOf } from "../src/security.js";
import { ORIGIN, type Suite, TEST_DB, login, setupApi } from "./helpers.js";

/**
 * A route registered without its preHandler must fail, never run as a default
 * user, site or perspective.
 */
describe("a route without its preHandler", () => {
  let s: Suite;
  let app: Suite["app"];
  const readers: Record<string, (req: FastifyRequest) => unknown> = {
    user: userOf,
    ctx: accessCtxOf,
    csrf: sessionCsrfOf,
    perspective: perspectiveOf,
    site: deliverySiteOf,
  };

  beforeAll(async () => {
    s = await setupApi();
    app = await buildApp({
      env: loadEnv({ DATABASE_URL: TEST_DB, NODE_ENV: "test", CORS_ORIGIN: ORIGIN, COOKIE_SECURE: "false", UPLOADS_DIR: `${process.env.TMPDIR ?? "/tmp"}/paperboy-uploads-test` }),
      db: s.app.db,
    });
    for (const [name, read] of Object.entries(readers)) app.get(`/unguarded/${name}`, async (req) => ({ read: read(req) }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await s.app.close();
  });

  it.each(["user", "ctx", "csrf"])("answers 401 to a logged-out request for the %s", async (name) => {
    const res = await app.inject({ url: `/unguarded/${name}` });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized", message: "Authentication required" });
  });

  it.each(["perspective", "site"])("answers 500, not a default, for the delivery %s", async (name) => {
    const res = await app.inject({ url: `/unguarded/${name}`, headers: { cookie: (await login(app, "admin@paperboy.test", "Admin!Passw0rd")).cookie } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error", message: "Internal server error" });
  });

  it("reads the real user when there is a session", async () => {
    const { cookie } = await login(app, "editor@paperboy.test", "Editor!Passw0rd");
    const res = await app.inject({ url: "/unguarded/user", headers: { cookie } });
    expect(res.json().read.email).toBe("editor@paperboy.test");
  });
});
