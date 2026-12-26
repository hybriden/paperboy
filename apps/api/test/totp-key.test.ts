import { afterEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "@paperboy/db";

const save = { MFA_SECRET: process.env.MFA_SECRET, SESSION_SECRET: process.env.SESSION_SECRET };
afterEach(() => {
  if (save.MFA_SECRET === undefined) delete process.env.MFA_SECRET;
  else process.env.MFA_SECRET = save.MFA_SECRET;
  if (save.SESSION_SECRET === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = save.SESSION_SECRET;
});

describe("TOTP-secret encryption key (MFA_SECRET)", () => {
  it("treats an empty MFA_SECRET as unset and falls back to SESSION_SECRET (not sha256(''))", () => {
    process.env.SESSION_SECRET = "session-secret-used-for-totp-key-xyz";
    process.env.MFA_SECRET = "";
    const ct = encryptSecret("JBSWY3DPEHPK3PXP", "totp");
    process.env.MFA_SECRET = "session-secret-used-for-totp-key-xyz";
    expect(decryptSecret(ct, "totp")).toBe("JBSWY3DPEHPK3PXP");
  });
});
