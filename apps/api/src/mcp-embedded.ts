import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyBaseLogger } from "fastify";

const MCP_DIR = fileURLToPath(new URL("../../mcp/", import.meta.url));

export interface EmbeddedMcp {
  current(): ChildProcess | undefined;
  stop(): void;
}

export function startEmbeddedMcp(opts: {
  port: number;
  publicUrl: string;
  log: FastifyBaseLogger;
  env?: NodeJS.ProcessEnv;
  restartDelayMs?: number;
}): EmbeddedMcp {
  const tsxLoader = pathToFileURL(createRequire(`${MCP_DIR}package.json`).resolve("tsx")).href;
  const restartDelayMs = opts.restartDelayMs ?? 5_000;
  let child: ChildProcess | undefined;
  let stopped = false;
  let restartTimer: NodeJS.Timeout | undefined;

  const start = (): void => {
    // Why: The tsx CLI runs the server as a grandchild, which is orphaned and keeps the port if the CLI is killed.
    const proc = spawn(process.execPath, ["--import", tsxLoader, "src/server.ts"], {
      cwd: MCP_DIR,
      env: { ...(opts.env ?? process.env), MCP_HTTP_PORT: String(opts.port), PUBLIC_URL: opts.publicUrl },
      stdio: ["ignore", "inherit", "inherit"],
    });
    child = proc;
    proc.on("error", (err) => opts.log.error({ err }, "embedded MCP server failed to start"));
    proc.on("exit", (code, signal) => {
      child = undefined;
      if (stopped) return;
      opts.log.error({ code, signal }, `embedded MCP server exited — restarting in ${restartDelayMs} ms`);
      restartTimer = setTimeout(start, restartDelayMs);
    });
  };
  start();

  return {
    current: () => child,
    stop() {
      stopped = true;
      clearTimeout(restartTimer);
      child?.kill("SIGTERM");
    },
  };
}
