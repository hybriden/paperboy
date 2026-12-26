import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupApi, type Suite } from "../../../apps/api/test/helpers.js";
import { createUser, getAccessContext } from "../src/index.js";
import {
  exchangeAuthorizationCode,
  refreshOAuthToken,
  revokeOAuthGrant,
  revokeOAuthToken,
  revokeUserGrants,
  verifyOAuthAccessToken,
} from "../src/oauth-grants.access.js";
import { oauthClient, oauthCode } from "../src/schema.js";

const RESOURCE = "https://cms.example.org/mcp";
const CLIENT = `client-${randomBytes(8).toString("hex")}`;
const OTHER_CLIENT = `${CLIENT}-other`;
const REDIRECT = "https://client.example.net/callback";
const INVALID_GRANT = { code: "invalid_grant" };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("oauth-grants.access", () => {
  let s: Suite;
  let ownerId: string;
  let otherId: string;
  let adminId: string;

  const user = (name: string, role: "Admin" | "Editor") =>
    createUser(s.app.db, { email: `${name}@paperboy.test`, name, password: "Str0ng!Passw0rd", roles: [role] });

  beforeAll(async () => {
    s = await setupApi();
    ownerId = await user("owner", "Editor");
    otherId = await user("other", "Editor");
    adminId = await user("grant-admin", "Admin");
    await s.app.db.insert(oauthClient).values([CLIENT, OTHER_CLIENT].map((clientId) => ({ clientId, clientName: clientId, redirectUris: [REDIRECT] })));
  });
  afterAll(() => s.app.close());

  async function consented(userId: string, expiresAt = new Date(Date.now() + 60_000)) {
    const code = randomBytes(16).toString("hex");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    await s.app.db
      .insert(oauthCode)
      .values({ codeHash: sha256(code), clientId: CLIENT, userId, siteId: "site_default", redirectUri: REDIRECT, codeChallenge, resource: RESOURCE, expiresAt });
    return { code, codeVerifier, clientId: CLIENT, redirectUri: REDIRECT };
  }
  const connect = async (userId: string) => exchangeAuthorizationCode(s.app.db, await consented(userId), RESOURCE);
  const verify = (token: string, resource = RESOURCE) => verifyOAuthAccessToken(s.app.db, token, resource);

  it("exchangeAuthorizationCode gives the consenting user's access, in the consented site", async () => {
    const tokens = await connect(ownerId);
    expect(await verify(tokens.access_token)).toMatchObject({ userId: ownerId, siteId: "site_default" });
  });

  it("exchangeAuthorizationCode refuses a wrong verifier, another client, an expired and an unknown code", async () => {
    const good = await consented(ownerId);
    const expired = await consented(ownerId, new Date(Date.now() - 1000));
    const attempts = [{ ...good, codeVerifier: "wrong" }, { ...good, clientId: OTHER_CLIENT }, expired, { ...good, code: "unknown" }];
    for (const attempt of attempts) await expect(exchangeAuthorizationCode(s.app.db, attempt, RESOURCE)).rejects.toMatchObject(INVALID_GRANT);
  });

  it("exchangeAuthorizationCode refuses a replayed code and revokes what it first issued", async () => {
    const input = await consented(ownerId);
    const tokens = await exchangeAuthorizationCode(s.app.db, input, RESOURCE);
    await expect(exchangeAuthorizationCode(s.app.db, input, RESOURCE)).rejects.toMatchObject(INVALID_GRANT);
    expect(await verify(tokens.access_token)).toBeNull();
  });

  it("refreshOAuthToken rotates for the right client and refuses a spent token or another client", async () => {
    const first = await connect(ownerId);
    const refreshToken = first.refresh_token;
    await expect(refreshOAuthToken(s.app.db, { refreshToken, clientId: OTHER_CLIENT }, RESOURCE)).rejects.toMatchObject(INVALID_GRANT);
    const second = await refreshOAuthToken(s.app.db, { refreshToken, clientId: CLIENT }, RESOURCE);
    expect(await verify(second.access_token)).toMatchObject({ userId: ownerId });
    expect(await verify(first.access_token)).toBeNull();
    await expect(refreshOAuthToken(s.app.db, { refreshToken, clientId: CLIENT }, RESOURCE)).rejects.toMatchObject(INVALID_GRANT);
  });

  it("verifyOAuthAccessToken refuses an unknown token, a refresh token and another resource", async () => {
    const tokens = await connect(ownerId);
    expect(await verify(tokens.access_token)).toMatchObject({ userId: ownerId });
    expect(await verify("mcpa_unknown")).toBeNull();
    expect(await verify(tokens.refresh_token)).toBeNull();
    expect(await verify(tokens.access_token, "https://other.example.org/mcp")).toBeNull();
  });

  it("revokeOAuthToken ends that connection only", async () => {
    const [ended, kept] = [await connect(ownerId), await connect(ownerId)];
    await revokeOAuthToken(s.app.db, ended.refresh_token);
    expect(await verify(ended.access_token)).toBeNull();
    await expect(refreshOAuthToken(s.app.db, { refreshToken: ended.refresh_token }, RESOURCE)).rejects.toMatchObject(INVALID_GRANT);
    expect(await verify(kept.access_token)).toMatchObject({ userId: ownerId });
  });

  it("revokeUserGrants ends every connection of that user and nobody else's", async () => {
    const [mine, theirs] = [await connect(ownerId), await connect(otherId)];
    await revokeUserGrants(s.app.db, ownerId);
    expect(await verify(mine.access_token)).toBeNull();
    expect(await verify(theirs.access_token)).toMatchObject({ userId: otherId });
  });

  it("revokeOAuthGrant works for the owner and an Admin, and refuses another user", async () => {
    for (const [revoker, allowed] of [[otherId, false], [ownerId, true], [adminId, true]] as const) {
      const tokens = await connect(ownerId);
      const grant = await verify(tokens.access_token);
      const revoking = revokeOAuthGrant(s.app.db, await getAccessContext(s.app.db, revoker), grant?.grantId ?? -1);
      if (allowed) await revoking;
      else await expect(revoking).rejects.toMatchObject({ status: 404 });
      expect((await verify(tokens.access_token)) === null).toBe(allowed);
    }
  });
});
