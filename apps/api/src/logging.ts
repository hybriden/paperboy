import { errorMessage } from "./errors.js";

/**
 * pino error serializer that never logs bound query parameters.
 *
 * drizzle-orm wraps a failed query as `DrizzleQueryError`, whose `.message` is
 * built as `Failed query: <sql>\nparams: <bound values>` — so the bound values
 * land in `err.message` as free text. The SQL itself uses `$1,$2` placeholders
 * (safe), but the params carry real values: `readSession` runs on EVERY request
 * and binds the opaque session token, and writes touching users/keys bind their
 * material. pino's default `err` serializer emits `err.message` verbatim, so a
 * DB error reaching a `log.error({ err })` would write that token to the log.
 *
 * Path-based `redact` can't reach a substring of `err.msg`; a serializer can.
 * This keeps the query (placeholders only) and everything useful, and replaces
 * only the `params:` tail — on the error and its `cause` — with `[redacted]`.
 */
const PARAMS_TAIL = /\nparams:[\s\S]*/i;

function redactParams(message: string): string {
  return message.replace(PARAMS_TAIL, "\nparams: [redacted]");
}

function redactStack(stack: unknown, message: string): string {
  if (typeof stack !== "string") return "";
  const at = message ? stack.indexOf(message) : -1;
  return at < 0 ? redactParams(stack) : stack.slice(0, at) + redactParams(message) + stack.slice(at + message.length);
}

type SerializedErr = {
  type: string;
  message: string;
  stack: string;
  code?: unknown;
  statusCode?: unknown;
  cause?: { type: string; message: string };
};

export function safeErrSerializer(err: unknown): SerializedErr {
  const e = (err ?? {}) as {
    name?: string;
    message?: unknown;
    stack?: string;
    code?: unknown;
    statusCode?: unknown;
    cause?: { name?: string; message?: unknown };
  };
  const message = errorMessage(err);
  const out: SerializedErr = {
    type: e.name ?? "Error",
    message: redactParams(message),
    stack: redactStack(e.stack, message),
    code: e.code,
    statusCode: e.statusCode,
  };
  if (e.cause && typeof e.cause === "object") {
    out.cause = { type: e.cause.name ?? "Error", message: redactParams(errorMessage(e.cause)) };
  }
  return out;
}
