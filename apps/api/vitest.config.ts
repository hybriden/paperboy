import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    hookTimeout: 60_000,
    testTimeout: 30_000,
    // Why: The test files share one database and reseed it, so they cannot run in parallel.
    fileParallelism: false,
    pool: "forks",
    maxWorkers: 1,
    env: { PAPERBOY_TOOLSETS: "all" },
    coverage: {
      provider: "v8",
      allowExternal: true,
      include: [
        "**/apps/api/src/**/*.ts",
        "**/packages/db/src/**/*.ts",
        "**/packages/shared/src/**/*.ts",
      ],
      exclude: ["**/*.d.ts", "**/seed.ts", "**/migrate.ts"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "./coverage",
      // Why: Only raise these; lowering them to make a red run pass hides code that lost its tests.
      thresholds: { lines: 91.5, statements: 87.5, functions: 87.5, branches: 77 },
    },
  },
});
