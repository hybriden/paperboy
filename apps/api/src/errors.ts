export function errorField(err: unknown, key: string): unknown {
  return typeof err === "object" && err !== null ? Reflect.get(err, key) : undefined;
}

export function errorMessage(err: unknown): string {
  const message = errorField(err, "message");
  return typeof message === "string" ? message : String(err);
}
