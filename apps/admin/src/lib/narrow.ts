export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function parseJson(text: string): unknown {
  return JSON.parse(text);
}

export function isOneOf<T extends string | number>(allowed: readonly T[], value: unknown): value is T {
  return allowed.some((candidate) => candidate === value);
}

export function oneOf<T extends string | number>(allowed: readonly T[], value: unknown): T {
  if (!isOneOf(allowed, value)) throw new Error(`Expected one of ${allowed.join(", ")}, got ${String(value)}`);
  return value;
}

export function itemAt<T>(list: ArrayLike<T>, index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item at index ${index} (length ${list.length})`);
  return item;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function inputText(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}
