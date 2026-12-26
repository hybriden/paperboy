import { describe, expect, it } from "vitest";
import { verifyPreviewToken as verifyInFrontend } from "@paperboycms/client/preview-token";
import {
  PREVIEW_TOKEN_TTL_MS,
  mintPreviewToken,
  signPreviewToken,
  verifyPreviewToken as verifyInApi,
} from "@paperboy/shared/preview-token";

const SECRET = "cross-impl-preview-secret";

describe("preview token: API signer ↔ client verifier", () => {
  it("a token minted by the API verifies in a frontend", async () => {
    const { token, expiresAt } = mintPreviewToken(SECRET);
    expect(await verifyInFrontend(SECRET, token)).toBe(true);
    expect(await verifyInFrontend(SECRET, token, expiresAt - 1)).toBe(true);
    expect(await verifyInFrontend(SECRET, token, expiresAt)).toBe(false);
  });

  it("agrees on the TTL boundary to the millisecond", async () => {
    const now = 1_700_000_000_000;
    const { token } = mintPreviewToken(SECRET, now);
    const lastValid = now + PREVIEW_TOKEN_TTL_MS - 1;
    expect(verifyInApi(SECRET, token, lastValid)).toBe(true);
    expect(await verifyInFrontend(SECRET, token, lastValid)).toBe(true);
    expect(verifyInApi(SECRET, token, lastValid + 1)).toBe(false);
    expect(await verifyInFrontend(SECRET, token, lastValid + 1)).toBe(false);
  });

  it("computes the same MAC, so neither side accepts what the other rejects", async () => {
    const exp = 1_800_000_000_000;
    const fromApi = signPreviewToken(SECRET, exp);
    expect(await verifyInFrontend(SECRET, fromApi, exp - 1)).toBe(true);
    expect(await verifyInFrontend("almost-the-same-secret", fromApi, exp - 1)).toBe(false);
  });

  it("fails closed identically on every malformed input", async () => {
    const exp = String(Date.now() + 60_000);
    const junk = [
      "",
      ".",
      `${exp}.`,
      exp,
      `.${"0".repeat(64)}`,
      `${exp}.${"0".repeat(64)}`,
      `${exp}.${"0".repeat(63)}`,
      `${exp}.NOTHEX${"0".repeat(58)}`,
      `${exp}.${"0".repeat(64).toUpperCase()}`,
      "abc.def",
      "-1.aabb",
      `1e3.${"0".repeat(64)}`,
      ` ${exp}.${"0".repeat(64)}`,
      null,
      undefined,
    ];
    for (const bad of junk) {
      const api = verifyInApi(SECRET, bad);
      const frontend = await verifyInFrontend(SECRET, bad);
      expect(api, `api accepted ${JSON.stringify(bad)}`).toBe(false);
      expect(frontend, `frontend disagreed on ${JSON.stringify(bad)}`).toBe(api);
    }
  });

  it("both refuse to authorise anything when PREVIEW_SECRET is unset", async () => {
    const token = signPreviewToken("", Date.now() + 60_000);
    expect(verifyInApi("", token)).toBe(false);
    expect(await verifyInFrontend("", token)).toBe(false);
  });
});
