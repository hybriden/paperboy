export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stringify a scalar value (e.g. a TipTap attr, typed `unknown` but only ever a
 * scalar at runtime). Objects/arrays/null collapse to "" rather than the useless
 * "[object Object]" — and the explicit narrowing satisfies no-base-to-string.
 */
export function scalarToString(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}
