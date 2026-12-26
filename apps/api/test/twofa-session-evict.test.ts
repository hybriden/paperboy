import { currentCode } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("toggling 2FA evicts the user's other sessions", () => {
  let s: Suite;
  beforeAll(async () => {
    s = await setupApi();
  });
  afterAll(async () => {
    await s.app.close();
  });

  it("enabling 2FA invalidates a previously-issued session but not the acting one", async () => {
    const stale = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
    const acting = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");

    expect((await s.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: stale.cookie } })).statusCode).toBe(200);

    const setup = await s.app.inject({ method: "POST", url: "/api/v1/auth/2fa/setup", headers: authHeaders(acting) });
    const secret = setup.json().secret as string;
    const enable = await s.app.inject({ method: "POST", url: "/api/v1/auth/2fa/enable", headers: authHeaders(acting), payload: { code: currentCode(secret), password: "Editor!Passw0rd" } });
    expect(enable.statusCode).toBe(200);

    expect((await s.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: stale.cookie } })).statusCode).toBe(401);
    expect((await s.app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { cookie: acting.cookie } })).statusCode).toBe(200);
  });
});
