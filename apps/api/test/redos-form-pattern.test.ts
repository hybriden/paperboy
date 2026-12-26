import { submissionSchemaFor } from "@paperboy/shared";
import { describe, expect, it } from "vitest";

const spec = (pattern: string) =>
  ({
    documentId: "d",
    fields: [{ name: "code", kind: "text", label: "Code", required: false, pattern }],
  }) as never;

describe("form-field pattern is ReDoS-safe (P?-review)", () => {
  it("does not hang on a catastrophic pattern — it is dropped, so the input is accepted fast", () => {
    // Why: If this pattern were ever compiled and run, the parse would hang until the test times out.
    const schema = submissionSchemaFor(spec("(a+)+$"));
    const evil = "a".repeat(40) + "!";
    const started = Date.now();
    const res = schema.safeParse({ code: evil });
    expect(res.success).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  }, 4000);

  it("still enforces a SAFE pattern (linear, no nested quantifiers)", () => {
    const schema = submissionSchemaFor(spec("^[0-9]{3}$"));
    expect(schema.safeParse({ code: "abc" }).success).toBe(false);
    expect(schema.safeParse({ code: "123" }).success).toBe(true);
  });
});
