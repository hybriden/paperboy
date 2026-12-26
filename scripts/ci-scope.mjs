import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const JOBS = ["api", "browser", "quickstart", "pglite"];

// Why: The first match wins and an unlisted path runs every job, so a new folder can never slip past the tests.
const RULES = [
  { path: /^(?:docs|evals)\//, jobs: [] },
  { path: /^[^/]+\.md$/, jobs: [] },
  { path: /^LICENSE$/, jobs: [] },
  { path: /(?:^|\/)(?:package\.json|Dockerfile|\.npmrc)$/, jobs: JOBS },
  { path: /^apps\/admin\/src\/lib\/field-filter\.ts$/, jobs: ["api", "browser"] },
  { path: /^apps\/(?:admin|web)\//, jobs: ["browser"] },
  { path: /^apps\/(?:api|mcp)\/test\//, jobs: ["api"] },
  { path: /^apps\/(?:api|mcp)\/src\//, jobs: ["api", "browser", "quickstart"] },
];

export function jobsFor(files) {
  if (files.length === 0) return JOBS;
  const needed = new Set(files.flatMap((file) => RULES.find((rule) => rule.path.test(file))?.jobs ?? JOBS));
  return JOBS.filter((job) => needed.has(job));
}

function main() {
  const files = readFileSync(0, "utf8").split("\0").filter(Boolean);
  const jobs = jobsFor(files);
  const lines = JOBS.map((job) => `${job}=${jobs.includes(job)}`).join("\n");
  console.log(`${files.length} changed files\n${lines}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
