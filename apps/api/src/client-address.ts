import type { FastifyRequest, FastifyServerOptions } from "fastify";
import { parseTrustProxy } from "./env.js";

export function clientAddressOptions(trustProxy: string): Pick<FastifyServerOptions, "trustProxy" | "rewriteUrl"> {
  return {
    trustProxy: parseTrustProxy(trustProxy),
    // Why: Azure forwards the client address with a port, so per-IP limits counted connections; an onRequest hook runs too late to fix it.
    rewriteUrl: (raw) => {
      const xff = raw.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.includes(":")) raw.headers["x-forwarded-for"] = stripForwardedPorts(xff);
      return raw.url ?? "/";
    },
  };
}

export function stripForwardedPorts(xff: string): string {
  return xff
    .split(",")
    .map((hop) => hop.trim().replace(/^\[([^\]]+)\](?::\d+)?$/, "$1").replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, "$1"))
    .join(", ");
}

export function forwardedForHeader(req: Pick<FastifyRequest, "headers" | "socket">): { "x-forwarded-for": string } {
  return { "x-forwarded-for": [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ") };
}
