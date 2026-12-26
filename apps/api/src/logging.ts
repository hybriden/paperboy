import { errorMessage } from "./errors.js";

// Why: Drizzle puts bound values, including session tokens, in the error message text, where pino's path-based redaction cannot reach them.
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
