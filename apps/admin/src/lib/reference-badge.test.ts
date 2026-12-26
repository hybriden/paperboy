import { describe, expect, it } from "vitest";
import { referenceBadge } from "./reference-badge.js";

describe("referenceBadge", () => {
  it("badges a target that has no published version anywhere (the reported bug)", () => {
    expect(referenceBadge({ locales: { en: { status: "draft" } } })).toBe("draft");
    expect(referenceBadge({ locales: { en: { status: "draft" }, nb: { status: "draft" } } })).toBe("draft");
  });

  it("stays silent when the target is published", () => {
    expect(referenceBadge({ locales: { en: { status: "published" } } })).toBeNull();
  });

  it("stays silent when the target is published in another locale only", () => {
    expect(referenceBadge({ locales: { en: { status: "published" }, nb: { status: "draft" } } })).toBeNull();
  });

  it("stays silent for a target it cannot see", () => {
    expect(referenceBadge(undefined)).toBeNull();
    expect(referenceBadge({ locales: {} })).toBeNull();
  });
});
