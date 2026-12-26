#!/usr/bin/env node
// Why: 2FA accounts sign in without a password, so losing their TOTP secret in a rotation locks them out.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Why: postgres and tsx are installed under packages/db, so a bare import does not resolve from here.
const dbRequire = createRequire(join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "db", "package.json"));
const { default: postgres } = dbRequire("postgres");
const { tsImport } = dbRequire("tsx/esm/api");
const { encryptSecret, decryptSecret } = await tsImport("../packages/db/src/totp.ts", import.meta.url);

const { DATABASE_URL, OLD_MFA_SECRET, NEW_MFA_SECRET } = process.env;
const COMMIT = process.argv.includes("--commit");

if (!DATABASE_URL || !OLD_MFA_SECRET || !NEW_MFA_SECRET) {
  console.error("Required env: DATABASE_URL, OLD_MFA_SECRET, NEW_MFA_SECRET");
  process.exit(1);
}
if (OLD_MFA_SECRET === NEW_MFA_SECRET) {
  console.error("OLD_MFA_SECRET and NEW_MFA_SECRET are identical — nothing to do.");
  process.exit(1);
}
if (/change-me|please-override/i.test(NEW_MFA_SECRET) || NEW_MFA_SECRET.length < 16) {
  console.error("NEW_MFA_SECRET must be >= 16 chars and not a placeholder — the API's env guard would refuse it.");
  process.exit(1);
}

const useKey = (secret) => {
  // oxlint-disable-next-line node-security/require-secure-credential-storage -- totp.ts reads its key from process.env, and both keys already arrived through this process's own environment, so nothing new is exposed
  process.env.MFA_SECRET = secret;
};
const decryptWith = (secret, cipher, purpose) => {
  useKey(secret);
  return decryptSecret(cipher, purpose);
};
const encryptWith = (secret, plain, purpose) => {
  useKey(secret);
  return encryptSecret(plain, purpose);
};

const rekey = (cipher, purpose) => encryptWith(NEW_MFA_SECRET, decryptWith(OLD_MFA_SECRET, cipher, purpose), purpose);

const CIPHER_SETTINGS = [
  { key: "aiApiKey", purpose: "ai.key" },
  { key: "mailSecret", purpose: "mail.secret" },
];

const sql = postgres(DATABASE_URL, { max: 1 });

try {
  // Why: Everything is decrypted before the first write, so a wrong old secret changes nothing.
  const plan = [];

  const users = await sql`SELECT id, email, totp_secret FROM users WHERE totp_secret IS NOT NULL`;
  for (const u of users) {
    plan.push({ kind: "user", id: u.id, what: `users.totp_secret (${u.email})`, next: rekey(u.totp_secret, "totp") });
  }

  for (const { key, purpose } of CIPHER_SETTINGS) {
    const [row] = await sql`SELECT value FROM site_setting WHERE key = ${key}`;
    if (row?.value?.cipher) {
      plan.push({ kind: "cipher", key, purpose, what: `site_setting.${key}`, next: { ...row.value, cipher: rekey(row.value.cipher, purpose) } });
    }
  }

  const stock = await sql`SELECT value FROM site_setting WHERE key = 'stockImageProvider'`;
  if (stock[0]?.value?.apiKey?.cipher) {
    const v = stock[0].value;
    plan.push({
      kind: "setting",
      key: "stockImageProvider",
      what: "site_setting.stockImageProvider.apiKey",
      next: { ...v, apiKey: { ...v.apiKey, cipher: rekey(v.apiKey.cipher, "stock.key") } },
    });
  }

  if (plan.length === 0) {
    console.log("\nNothing is encrypted with this key — MFA_SECRET can be changed freely.\n");
    process.exit(0);
  }

  console.log(`\nAll ${plan.length} value(s) decrypted cleanly with OLD_MFA_SECRET:`);
  for (const p of plan) console.log(`  • ${p.what}`);

  if (!COMMIT) {
    console.log("\nDRY RUN — nothing written. Re-run with --commit to apply.\n");
    process.exit(0);
  }

  await sql.begin(async (tx) => {
    for (const p of plan) {
      if (p.kind === "user") {
        await tx`UPDATE users SET totp_secret = ${p.next} WHERE id = ${p.id}`;
      } else {
        await tx`UPDATE site_setting SET value = ${tx.json(p.next)} WHERE key = ${p.key}`;
      }
    }
  });

  for (const p of plan) {
    if (p.kind === "user") {
      const [row] = await sql`SELECT totp_secret FROM users WHERE id = ${p.id}`;
      decryptWith(NEW_MFA_SECRET, row.totp_secret, "totp");
    } else if (p.kind === "cipher") {
      const [row] = await sql`SELECT value FROM site_setting WHERE key = ${p.key}`;
      decryptWith(NEW_MFA_SECRET, row.value.cipher, p.purpose);
    } else {
      const [row] = await sql`SELECT value FROM site_setting WHERE key = 'stockImageProvider'`;
      decryptWith(NEW_MFA_SECRET, row.value.apiKey.cipher, "stock.key");
    }
  }

  console.log(`\n✓ Re-keyed and verified ${plan.length} value(s) under the new key.`);
  console.log("Next: set MFA_SECRET to the NEW value in .env, then recreate api (and mcp).\n");
} catch (err) {
  console.error(`\n✗ Aborted: ${err.message}`);
  console.error("An auth-tag failure means OLD_MFA_SECRET is not the key this data was encrypted with.\n");
  process.exitCode = 1;
} finally {
  await sql.end();
}
