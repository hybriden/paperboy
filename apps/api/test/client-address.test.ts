import type { Socket } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { clientAddressOptions, forwardedForHeader, stripForwardedPorts } from "../src/client-address.js";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function seenIp(trustProxy: string, remoteAddress: string, forwardedFor: string): Promise<string> {
  app = Fastify(clientAddressOptions(trustProxy));
  app.get("/ip", async (req) => req.ip);
  const res = await app.inject({ url: "/ip", remoteAddress, headers: { "x-forwarded-for": forwardedFor } });
  return res.body;
}

describe("the client's address", () => {
  it("ignores the header when no proxy is trusted", async () => {
    expect(await seenIp("false", "198.51.100.9", "203.0.113.7")).toBe("198.51.100.9");
  });

  it("ignores the header from an address that is not our proxy", async () => {
    expect(await seenIp("10.0.0.0/8", "198.51.100.9", "203.0.113.7")).toBe("198.51.100.9");
  });

  it("reads the header from our proxy, without the port", async () => {
    expect(await seenIp("10.0.0.0/8", "10.1.2.3", "203.0.113.7:9577")).toBe("203.0.113.7");
  });

  it("takes the hop our proxy saw, not one the client wrote before it", async () => {
    expect(await seenIp("10.0.0.0/8", "10.1.2.3", "192.0.2.1, 203.0.113.7:9577")).toBe("203.0.113.7");
  });
});

describe("stripForwardedPorts", () => {
  it("strips ports and brackets, and leaves a bare IPv6 alone", () => {
    expect(stripForwardedPorts("203.0.113.7:9577, [2001:db8::1]:443,2001:db8::2")).toBe("203.0.113.7, 2001:db8::1, 2001:db8::2");
  });
});

describe("forwardedForHeader", () => {
  const socket = { remoteAddress: "10.1.2.3" } as Socket;
  it("appends the connection's own address to the chain", () => {
    expect(forwardedForHeader({ headers: { "x-forwarded-for": "203.0.113.7" }, socket })).toEqual({ "x-forwarded-for": "203.0.113.7, 10.1.2.3" });
  });
  it("starts the chain when there is none", () => {
    expect(forwardedForHeader({ headers: {}, socket })).toEqual({ "x-forwarded-for": "10.1.2.3" });
  });
});
