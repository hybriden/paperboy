import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export interface McpHttpDeps {
  httpPath: string;
  /**
   * Authenticate the request → the id of the user it acts as, or null to refuse.
   * May reject (e.g. a DB error).
   */
  authorize: (req: IncomingMessage) => Promise<string | null>;
  /** The WWW-Authenticate value on a 401. With OAuth it names the resource metadata. */
  challenge?: string;
  /** OAuth protected-resource metadata (RFC 9728), served at these paths. */
  resourceMetadata?: { paths: string[]; body: unknown };
  /** A server for a new session; may throw an HttpError to refuse it (e.g. a bad ?toolsets=). */
  buildServer: (req: IncomingMessage) => McpServer;
  sessions: Map<string, StreamableHTTPServerTransport>;
  /** Last-touched timestamp per session id, for the idle sweep. */
  lastSeen: Map<string, number>;
}

/** A request the client got wrong: answered with this status and message, not a 500. */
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

/**
 * The Streamable-HTTP request handler for the MCP server, extracted so it is
 * testable without booting the process. Every awaited step that can reject —
 * including the `bearerOk` auth check, which issues a DB query for non-boot
 * tokens — MUST run inside the try/catch so a transient fault degrades to a
 * sanitized 500 instead of escaping as an unhandledRejection (which, on this
 * long-lived remote process, can hang the client socket or tear the process down).
 */
export function makeMcpHttpHandler(deps: McpHttpDeps) {
  // Which user opened each session. A session id is not a credential: another
  // user's valid token must not be able to drive it.
  const owners = new Map<string, string>();
  async function continueSession(sid: string, principal: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const existing = deps.sessions.get(sid);
    if (!existing) {
      // A session id we don't know: the process restarted, or the idle reaper
      // closed it. The spec requires 404 here — it is the signal a client
      // acts on to start a new session. Handing the request to a fresh
      // transport instead answered 400 "Server not initialized", and clients
      // (Claude among them) never recovered until the connector was re-added.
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
      // No known session → start a new one (the request must be `initialize`;
      // the transport replies with the right JSON-RPC error otherwise).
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

/**
 * Close sessions idle beyond `idleMs`, then evict oldest-seen down to
 * `maxSessions`. The Map is only pruned on a client's explicit DELETE
 * (transport.onclose), so a client that crashes without one would otherwise
 * leak a transport + McpServer forever on this long-lived process. Pure and
 * time-injected so it is unit-testable; the process runs it on an interval.
 */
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
      /* closing a dead transport must not throw the sweep */
    }
    sessions.delete(id);
    lastSeen.delete(id);
    closed++;
  };
  // Deleting a Map entry during keys() iteration is spec-safe: the current key
  // is not revisited and an unvisited deleted key is skipped — no snapshot needed.
  for (const id of sessions.keys()) {
    if (now - (lastSeen.get(id) ?? 0) > idleMs) drop(id);
  }
  if (sessions.size > maxSessions) {
    const oldestFirst = [...sessions.keys()].sort((a, b) => (lastSeen.get(a) ?? 0) - (lastSeen.get(b) ?? 0));
    for (const id of oldestFirst.slice(0, sessions.size - maxSessions)) drop(id);
  }
  return closed;
}
