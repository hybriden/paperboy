/** Stringify a scalar field value; objects/arrays/null become "" (never "[object Object]"). */
export function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}
