import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postFollowingRedirectsSafely } from "@paperboy/db";

describe("webhook dispatch — redirects are re-validated per hop", () => {
  let server: Server;
  let base: string;
  const seen: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(req.url ?? "");
      if (req.url === "/redirect-to-metadata") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/redirect-chain") {
        res.writeHead(302, { location: "/ok" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const assertAllowed = async (url: string): Promise<void> => {
    const host = new URL(url).hostname;
    if (host.startsWith("169.254.") || host === "::1") {
      throw new Error(`blocked internal host ${host}`);
    }
  };

  it("refuses to follow a 302 into the cloud metadata endpoint", async () => {
    await expect(
      postFollowingRedirectsSafely(`${base}/redirect-to-metadata`, { method: "POST", body: "{}" }, assertAllowed),
    ).rejects.toThrow(/169\.254|blocked/i);
  });

  it("still follows a legitimate same-host redirect", async () => {
    const res = await postFollowingRedirectsSafely(
      `${base}/redirect-chain`,
      { method: "POST", body: "{}" },
      assertAllowed,
    );
    expect(res.status).toBe(200);
  });

  it("bounds the hop count instead of looping forever", async () => {
    const loop = createServer((_req, res) => {
      res.writeHead(302, { location: "/again" });
      res.end();
    });
    await new Promise<void>((r) => loop.listen(0, "127.0.0.1", r));
    const loopBase = `http://127.0.0.1:${(loop.address() as AddressInfo).port}`;
    try {
      await expect(
        postFollowingRedirectsSafely(`${loopBase}/again`, { method: "POST", body: "{}" }, assertAllowed),
      ).rejects.toThrow(/redirect/i);
    } finally {
      await new Promise<void>((r) => loop.close(() => r()));
    }
  });

  it("connects to the address the guard VETTED, not to a second DNS answer (rebinding)", async () => {
    const port = (server.address() as AddressInfo).port;
    const hosts: string[] = [];
    server.prependListener("request", (req) => hosts.push(req.headers.host ?? ""));
    const res = await postFollowingRedirectsSafely(
      `http://pinned.example:${port}/hook`,
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      async () => ["127.0.0.1"],
    );
    expect(res.status).toBe(200);
    expect(hosts).toContain(`pinned.example:${port}`);
  });

  it("rejects a 3xx with no Location rather than treating it as success", async () => {
    const bare = createServer((_req, res) => {
      res.writeHead(302);
      res.end();
    });
    await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
    const bareBase = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
    try {
      await expect(
        postFollowingRedirectsSafely(`${bareBase}/x`, { method: "POST", body: "{}" }, assertAllowed),
      ).rejects.toThrow(/location/i);
    } finally {
      await new Promise<void>((r) => bare.close(() => r()));
    }
  });
});
