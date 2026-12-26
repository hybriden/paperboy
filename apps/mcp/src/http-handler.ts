import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export interface McpHttpDeps {
  httpPath: string;
  authorize: (req: IncomingMessage) => Promise<string | null>;
  challenge?: string;
  resourceMetadata?: { paths: string[]; body: unknown };
  buildServer: (req: IncomingMessage) => McpServer;
  sessions: Map<string, StreamableHTTPServerTransport>;
  lastSeen: Map<string, number>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (res: ServerResponse, code: number, body: unknown, extra: Record<string, string> = {}): void => {
  res.writeHead(code, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
};

// Why: The auth check queries the database, so outside the try block a brief fault becomes an unhandled rejection.
export function makeMcpHttpHandler(deps: McpHttpDeps) {
  // Why: A session id is not a credential, so another user's valid token must not be able to drive the session.
  const owners = new Map<string, string>();
  async function continueSession(sid: string, principal: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const existing = deps.sessions.get(sid);
    if (!existing) {
      // Why: Clients only start a new session on a 404; answering 400 left them broken until the connector was added again.
      owners.delete(sid);
      json(res, 404, { jsonrpc: "2.0", error: { code: -32001, message: "Session not found — initialize a new session" }, id: null });
      return;
    }
    if (owners.get(sid) !== principal) {
      json(res, 403, { error: "This session belongs to another user — initialize a new one" });
      return;
    }
    deps.lastSeen.set(sid, Date.now());
    await existing.handleRequest(req, res);
  }
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health") {
      json(res, 200, { ok: true });
      return;
    }
    if (deps.resourceMetadata?.paths.includes(path ?? "")) {
      json(res, 200, deps.resourceMetadata.body, { "access-control-allow-origin": "*" });
      return;
    }
    if (path !== deps.httpPath) {
      json(res, 404, { error: "not found" });
      return;
    }
    try {
      const principal = await deps.authorize(req);
      if (!principal) {
        json(res, 401, { error: "unauthorized" }, { "www-authenticate": deps.challenge ?? "Bearer" });
        return;
      }
      const sid = req.headers["mcp-session-id"];
      if (typeof sid === "string") {
        await continueSession(sid, principal, req, res);
        return;
      }
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          owners.set(id, principal);
          deps.sessions.set(id, transport);
          deps.lastSeen.set(id, Date.now());
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) {
          owners.delete(transport.sessionId);
          deps.sessions.delete(transport.sessionId);
          deps.lastSeen.delete(transport.sessionId);
        }
      };
      const reqServer = deps.buildServer(req);
      await reqServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (err instanceof HttpError) {
        json(res, err.status, { error: err.message });
        return;
      }
      console.error("[paperboy-mcp] request error:", err);
      if (!res.headersSent) json(res, 500, { error: "internal error" });
    }
  };
}

export function sweepIdleSessions<T extends { close?: () => unknown }>(
  sessions: Map<string, T>,
  lastSeen: Map<string, number>,
  now: number,
  idleMs: number,
  maxSessions: number,
): number {
  let closed = 0;
  const drop = (id: string): void => {
    const t = sessions.get(id);
    try {
      void t?.close?.();
    } catch {
      // Why: Closing a dead transport must not stop the sweep.
    }
    sessions.delete(id);
    lastSeen.delete(id);
    closed++;
  };
  for (const id of sessions.keys()) {
    if (now - (lastSeen.get(id) ?? 0) > idleMs) drop(id);
  }
  if (sessions.size > maxSessions) {
    const oldestFirst = [...sessions.keys()].sort((a, b) => (lastSeen.get(a) ?? 0) - (lastSeen.get(b) ?? 0));
    for (const id of oldestFirst.slice(0, sessions.size - maxSessions)) drop(id);
  }
  return closed;
}
