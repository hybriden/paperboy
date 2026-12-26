import { describe, expect, it } from "vitest";
import { safeErrSerializer } from "../src/logging.js";

describe("safeErrSerializer: the stack repeats the message", () => {
  it("redacts the params there too and keeps the trace", () => {
    const err = new Error('Failed query: select * from "session" where "id" = $1\nparams: sess_SECRETTOKEN123\n    at sess_SECOND');
    const { stack } = safeErrSerializer(err);
    expect(stack).not.toContain("sess_SEC");
    expect(stack).toContain("params: [redacted]");
    expect(stack).toContain("safe-err-serializer-stack.test.ts");
  });

  it("redacts a stack whose message changed after the throw", () => {
    const err = new Error("rewritten");
    err.stack = "Error: Failed query: select 1\nparams: sess_SECRETTOKEN123\n    at query.ts:1:1";
    expect(safeErrSerializer(err).stack).not.toContain("sess_SEC");
  });
});
