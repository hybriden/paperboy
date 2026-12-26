const SECRET_KEYS = new Set([
  "password",
  "newpassword",
  "oldpassword",
  "currentpassword",
  "code",
  "token",
  "secret",
  "apikey",
  "mfa",
  "totp",
  "backupcode",
]);

export function redactForLog(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEYS.has(k.toLowerCase()) ? "[redacted]" : v;
  }
  return out;
}
