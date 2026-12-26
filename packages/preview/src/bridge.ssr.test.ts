// @vitest-environment node
import { describe, expect, it } from "vitest";
import { initPreviewBridge } from "./bridge.js";

describe("initPreviewBridge without a DOM", () => {
  it("returns a no-op teardown instead of throwing", () => {
    expect(typeof document).toBe("undefined");
    let teardown: (() => void) | undefined;
    expect(() => {
      teardown = initPreviewBridge();
    }).not.toThrow();
    expect(typeof teardown).toBe("function");
    expect(() => teardown!()).not.toThrow();
  });
});
