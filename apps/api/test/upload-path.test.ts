import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { uploadPath } from "../src/upload-path.js";

describe("uploadPath", () => {
  const root = resolve("uploads-root");

  it("resolves a file inside the uploads folder", () => {
    expect(uploadPath(root, "a.png")).toBe(join(root, "a.png"));
    expect(uploadPath(root, "_variants", "a.png.w64q75.webp")).toBe(join(root, "_variants", "a.png.w64q75.webp"));
  });

  it.each(["../secret.txt", "../uploads-root-2/a.png", resolve("elsewhere.txt"), "."])("refuses %s", (file) => {
    expect(() => uploadPath(root, file)).toThrow("No such file");
  });
});
