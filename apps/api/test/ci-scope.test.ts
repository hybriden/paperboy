import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { jobsFor } from "../../../scripts/ci-scope.mjs";

const ALL = ["api", "browser", "quickstart", "pglite"];
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("which CI jobs a pull request runs", () => {
  it.each([
    ["docs/frontends.md", []],
    ["README.md", []],
    ["apps/admin/src/components/Login.tsx", ["browser"]],
    ["apps/web/app/page.tsx", ["browser"]],
    ["apps/api/test/redirects.test.ts", ["api"]],
    ["apps/api/src/app.ts", ["api", "browser", "quickstart"]],
  ])("%s", (file, jobs) => {
    expect(jobsFor([file])).toEqual(jobs);
  });

  it.each([
    "packages/shared/src/forms.ts",
    "packages/db/migrations/0001_init.sql",
    "pnpm-lock.yaml",
    "apps/admin/package.json",
    "docker-compose.yml",
    ".github/workflows/ci.yml",
    "scripts/ci-scope.mjs",
    "a-new-folder/file.ts",
  ])("%s runs everything", (file) => {
    expect(jobsFor([file])).toEqual(ALL);
  });

  it("adds up the jobs of all files, and runs everything when it knows no files", () => {
    expect(jobsFor(["docs/a.md", "apps/api/test/a.test.ts", "apps/admin/src/a.ts"])).toEqual(["api", "browser"]);
    expect(jobsFor([])).toEqual(ALL);
  });

  it("runs the API tests for every file outside apps/api that they import", () => {
    const imported = globSync("{apps/api,packages/db}/test/**/*.ts", { cwd: ROOT }).flatMap((test) =>
      [...readFileSync(join(ROOT, test), "utf8").matchAll(/(?:from|import|import\(|new URL\()\s*"(\.\.?\/[^"]+)"/g)].map(([, path = ""]) =>
        relative(ROOT, join(ROOT, dirname(test), path)).replaceAll("\\", "/").replace(/\.js$/, ".ts"),
      ),
    );
    expect(imported).toContain("apps/admin/src/lib/field-filter.ts");
    expect(imported.filter((file) => !jobsFor([file]).includes("api"))).toEqual([]);
  });
});
