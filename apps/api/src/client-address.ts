import type { FastifyRequest, FastifyServerOptions } from "fastify";
import { parseTrustProxy } from "./env.js";

export function clientAddressOptions(trustProxy: string): Pick<FastifyServerOptions, "trustProxy" | "rewriteUrl"> {
  return {
    // Configurable trusted-proxy boundary (M9). Defaults to trusting NOTHING;
    // operators pin the CIDRs or presets of the proxies actually in front, so
    // req.ip can't be spoofed via X-Forwarded-For. A HOP COUNT is refused —
    // parseTrustProxy explains why. (req.ip backs the IP rate-limits and audit
    // IPs, and request.host/protocol back generated URLs and cookie decisions.)
    trustProxy: parseTrustProxy(trustProxy),
    // Azure's front end forwards "203.0.113.7:9577". With the port, req.ip changed
    // per connection, so per-IP limits counted connections. req.ip is computed
    // from this header on read; rewriteUrl runs before anything reads it, the
    // "incoming request" log line included (an onRequest hook ran after it).
    rewriteUrl: (raw) => {
      const xff = raw.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.includes(":")) raw.headers["x-forwarded-for"] = stripForwardedPorts(xff);
      return raw.url ?? "/";
    },
  };
}

/** "203.0.113.7:9577, [2001:db8::1]:443" → "203.0.113.7, 2001:db8::1"; a bare IPv6 is left alone. */
export function stripForwardedPorts(xff: string): string {
  return xff
    .split(",")
    .map((hop) => hop.trim().replace(/^\[([^\]]+)\](?::\d+)?$/, "$1").replace(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, "$1"))
    .join(", ");
}

export function forwardedForHeader(req: Pick<FastifyRequest, "headers" | "socket">): { "x-forwarded-for": string } {
  return { "x-forwarded-for": [req.headers["x-forwarded-for"], req.socket.remoteAddress].filter(Boolean).join(", ") };
}
