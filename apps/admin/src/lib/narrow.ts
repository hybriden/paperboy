/** Real narrowing for values whose type is only known at runtime (JSON, DOM events, field values). */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** JSON.parse, but the result is `unknown` until a guard has looked at it. */
export function parseJson(text: string): unknown {
  return JSON.parse(text);
}

export function isOneOf<T extends string | number>(allowed: readonly T[], value: unknown): value is T {
  return allowed.some((candidate) => candidate === value);
}

/** The value as one of `allowed`: for a `<select>`, whose value can only be one of its options. */
export function oneOf<T extends string | number>(allowed: readonly T[], value: unknown): T {
  if (!isOneOf(allowed, value)) throw new Error(`Expected one of ${allowed.join(", ")}, got ${String(value)}`);
  return value;
}

/** An element that must exist: an out-of-range index is a bug, not a missing value. */
export function itemAt<T>(list: ArrayLike<T>, index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item at index ${index} (length ${list.length})`);
  return item;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A stored value as the text an input shows; an object has no text form. */
export function inputText(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}
