import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { forwardedForHeader } from "./client-address.js";

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

function withoutHopByHop(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)));
}

export async function registerMcpForward(app: FastifyInstance, upstreamUrl: string): Promise<void> {
  const target = new URL(upstreamUrl);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;

  const forward = (req: FastifyRequest, reply: FastifyReply): void => {
    reply.hijack();
    const res = reply.raw;
    const headers = { ...withoutHopByHop(req.headers), ...forwardedForHeader(req), "x-forwarded-proto": req.protocol };

    const upstream = send(
      { protocol: target.protocol, hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, withoutHopByHop(upstreamRes.headers));
        upstreamRes.pipe(res);
      },
    );
    upstream.on("error", (err) => {
      req.log.warn({ err, upstream: upstreamUrl }, "MCP upstream unreachable");
      if (res.headersSent) return void res.destroy();
      res.writeHead(502, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: "mcp_unavailable",
          message: "The MCP server behind this endpoint is not answering. Start it (docker compose --profile mcp up -d mcp), or unset MCP_UPSTREAM_URL if this instance serves no remote MCP.",
        }),
      );
    });
    res.on("close", () => upstream.destroy());
    req.raw.pipe(upstream);
  };

  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, _payload, done) => done(null));
    scope.route({
      method: ["GET", "POST", "DELETE"],
      url: "/mcp",
      schema: { hide: true },
      // Why: Hosted assistants serve many users from a few addresses, so a per-IP limit would block them all.
      config: { rateLimit: false },
      handler: forward,
    });
  });
}
