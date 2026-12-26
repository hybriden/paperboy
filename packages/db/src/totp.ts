import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";
import { Secret, TOTP } from "otpauth";

// Why: Bound into the ciphertext, so a value encrypted for one slot cannot be decrypted through another.
export type SecretPurpose = "totp" | "ai.key" | "stock.key" | "mail.secret";

const ISSUER = "Paperboy";

const MFA_DEV_FALLBACK = "dev-mfa-secret-change-me-please-32x";

// Why: `||` and not `??`: compose passes an empty MFA_SECRET, and a key derived from "" is the same on every install.
function encKey(): Buffer {
  const secret = process.env.MFA_SECRET || process.env.SESSION_SECRET || MFA_DEV_FALLBACK;
  if (process.env.NODE_ENV === "production" && secret === MFA_DEV_FALLBACK) {
    throw new Error("Refusing to derive the TOTP encryption key from the dev default: set MFA_SECRET or SESSION_SECRET in production");
  }
  return createHash("sha256").update(secret).digest();
}

export function generateSecret(): string {
  return new Secret({ size: 20 }).base32;
}

export function totpUri(secret: string, account: string): string {
  return new TOTP({ issuer: ISSUER, label: account, algorithm: "SHA1", digits: 6, period: 30, secret: Secret.fromBase32(secret) }).toString();
}

export function currentCode(secret: string): string {
  return new TOTP({ issuer: ISSUER, algorithm: "SHA1", digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate();
}

const TOTP_PERIOD = 30;

export function matchTotpStep(secret: string, code: string): number | null {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return null;
  const totp = new TOTP({ issuer: ISSUER, algorithm: "SHA1", digits: 6, period: TOTP_PERIOD, secret: Secret.fromBase32(secret) });
  const delta = totp.validate({ token, window: 1 });
  if (delta === null) return null;
  return Math.floor(Date.now() / 1000 / TOTP_PERIOD) + delta;
}

export function verifyTotp(secret: string, code: string): boolean {
  return matchTotpStep(secret, code) !== null;
}

export function encryptSecret(plain: string, purpose: SecretPurpose): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey(), iv);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v2:${purpose}:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${ct.toString("hex")}`;
}

export function decryptSecret(encrypted: string, purpose: SecretPurpose): string {
  if (encrypted.startsWith("v2:")) {
    const [, storedPurpose, ivHex, tagHex, ctHex] = encrypted.split(":");
    if (storedPurpose !== purpose) {
      throw new Error(`Encrypted secret is bound to "${storedPurpose}", refused for "${purpose}"`);
    }
    if (!ivHex || !tagHex || !ctHex) throw new Error("Invalid encrypted secret");
    const decipher = createDecipheriv("aes-256-gcm", encKey(), Buffer.from(ivHex, "hex"));
    decipher.setAAD(Buffer.from(purpose, "utf8"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]).toString("utf8");
  }
  // Why: Values from before purposes existed must stay readable, or users who already have 2FA are locked out.
  const [ivHex, tagHex, ctHex] = encrypted.split(":");
  if (!ivHex || !tagHex || !ctHex) throw new Error("Invalid encrypted secret");
  const decipher = createDecipheriv("aes-256-gcm", encKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]).toString("utf8");
}

const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const BACKUP_LEN = 10;

export function generateBackupCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let code = "";
    for (let j = 0; j < BACKUP_LEN; j++) code += BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)];
    codes.push(code);
  }
  return codes;
}

const normalizeBackup = (code: string): string => code.toUpperCase().replace(/\s/g, "");

// Why: A backup code is a full login without a password, so a fast hash could be cracked from a database dump.
export function hashBackupCode(code: string): Promise<string> {
  return argon2.hash(normalizeBackup(code));
}

// Why: One at a time on purpose, so only one argon2 check runs at once; codes with the old hash must keep working.
export async function verifyBackupCode(code: string, storedHashes: string[]): Promise<string | null> {
  const normalized = normalizeBackup(code);
  const legacyHex = createHash("sha256").update(normalized).digest("hex");
  for (const hash of storedHashes) {
    if (hash.startsWith("$argon2")) {
      if (await argon2.verify(hash, normalized).catch(() => false)) return hash;
    } else if (hash.length === legacyHex.length && timingSafeEqual(Buffer.from(hash), Buffer.from(legacyHex))) {
      return hash;
    }
  }
  return null;
}
