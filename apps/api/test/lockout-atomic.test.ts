import { createDb, createUser, verifyLogin } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_DB, type Suite, setupApi } from "./helpers.js";

describe("failed-login lockout counts concurrent attempts atomically (P1)", () => {
  let s: Suite;
  const raw = createDb(TEST_DB);
  const email = "lockout-race@paperboy.test";

  beforeAll(async () => {
    s = await setupApi();
    await createUser(s.app.db, {
      email,
      name: "Lockout Race",
      password: "Correct!Passw0rd",
      roles: ["Viewer"],
      sections: [],
    });
  });
  afterAll(async () => {
    await s.app.close();
    await raw.sql.end();
  });

  it("four simultaneous wrong passwords advance the counter by four, not one", async () => {
    // Why: Four stays below the limit of five, so no guess takes the locked branch that returns before counting.
    const attempts = Array.from({ length: 4 }, () =>
      verifyLogin(s.app.db, email, "wrong-password").then(
        () => "resolved",
        () => "rejected",
      ),
    );
    const outcomes = await Promise.all(attempts);
    expect(outcomes.every((o) => o === "rejected")).toBe(true);

    const rows = (await raw.sql`SELECT failed_attempts FROM users WHERE email=${email}`) as Array<{ failed_attempts: number }>;
    expect(rows[0].failed_attempts).toBe(4);
  });
});
