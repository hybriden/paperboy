import { type Server, createServer } from "node:http";
import { downloadBytes } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("stock download re-validates redirect hosts (SSRF)", () => {
  let server: Server;
  let port = 0;
  const allowed = (h: string) => h === "127.0.0.1";

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { location: "http://169.254.169.254/evil" });
        res.end();
        return;
      }
      if (req.url === "/img") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(Buffer.from([1, 2, 3, 4]));
        return;
      }
      if (req.url === "/big") {
        res.writeHead(200, { "content-type": "image/png" });
        const chunk = Buffer.alloc(1024 * 1024, 0);
        for (let i = 0; i < 6; i++) res.write(chunk);
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    server.close();
  });

  it("blocks a redirect to a non-allowlisted host", async () => {
    await expect(downloadBytes(`http://127.0.0.1:${port}/start`, "Test", allowed)).rejects.toThrow(/untrusted redirect host/i);
  });

  it("downloads normally when no redirect leaves the allowlist", async () => {
    const buf = await downloadBytes(`http://127.0.0.1:${port}/img`, "Test", allowed);
    expect(buf.length).toBe(4);
  });

  it("enforces the 5 MB cap on a Content-Length-less streamed body (S3-L7)", async () => {
    await expect(downloadBytes(`http://127.0.0.1:${port}/big`, "Test", allowed)).rejects.toThrow(/5 MB|larger/i);
  });
});
