import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminOriginsFromEnv, frameAncestorsFor } from "./csp";
import { proxy } from "../../proxy";

afterEach(() => {
  vi.unstubAllEnvs();
});

const ADMIN = "https://cms.neoteric.no";

function ancestors(overrides: Partial<Parameters<typeof frameAncestorsFor>[0]> = {}): string {
  return frameAncestorsFor({
    secFetchDest: null,
    hasPreviewCredential: false,
    hostname: "www.neoteric.no",
    adminOrigins: [ADMIN],
    ...overrides,
  });
}

describe("frameAncestorsFor: framing is scoped to the preview, not site-wide", () => {
  it("refuses framing on an ordinary top-level page view", () => {
    expect(ancestors({ secFetchDest: "document" })).toBe("'none'");
  });

  it("refuses framing on a subresource fetch too", () => {
    expect(ancestors({ secFetchDest: "empty" })).toBe("'none'");
  });

  it("allows the configured admin origin when the response IS being framed", () => {
    const csp = ancestors({ secFetchDest: "iframe" });
    expect(csp).toContain(ADMIN);
    expect(csp).not.toBe("'none'");
  });

  it("still allows framing after an in-iframe navigation drops the ?pbt= token", () => {
    expect(ancestors({ secFetchDest: "iframe", hasPreviewCredential: false })).toContain(ADMIN);
  });

  it("never allows an arbitrary third-party origin, even when framed", () => {
    expect(ancestors({ secFetchDest: "iframe" })).not.toContain("evil.com");
  });

  it("falls back to the preview credential when Sec-Fetch-Dest is absent (old browsers)", () => {
    expect(ancestors({ secFetchDest: null, hasPreviewCredential: true })).toContain(ADMIN);
    expect(ancestors({ secFetchDest: null, hasPreviewCredential: false })).toBe("'none'");
  });

  it("omits the localhost dev origins in production", () => {
    const prod = ancestors({ secFetchDest: "iframe", isProduction: true });
    expect(prod).not.toContain("localhost");
    expect(prod, "the configured admin must still be allowed").toContain(ADMIN);
  });

  it("keeps the localhost dev origins outside production", () => {
    expect(ancestors({ secFetchDest: "iframe", isProduction: false })).toContain("http://localhost:8090");
  });

  it("allows the same hostname on the admin port, so a LAN/dev host needs no config", () => {
    const csp = ancestors({ secFetchDest: "iframe", hostname: "192.168.1.20", adminOrigins: [] });
    expect(csp).toContain("http://192.168.1.20:8090");
  });
});

describe("proxy wires the decision to the real request", () => {
  const cspOf = (res: Response) => res.headers.get("content-security-policy") ?? "";

  it("a plain visitor gets frame-ancestors 'none'", () => {
    vi.stubEnv("ADMIN_ORIGINS", ADMIN);
    const req = new NextRequest("https://www.neoteric.no/en/about", {
      headers: { host: "www.neoteric.no", "sec-fetch-dest": "document" },
    });
    expect(cspOf(proxy(req))).toContain("frame-ancestors 'none'");
  });

  it("the CMS preview iframe gets the admin origin", () => {
    vi.stubEnv("ADMIN_ORIGINS", ADMIN);
    const req = new NextRequest("https://www.neoteric.no/en/about?pbt=tok", {
      headers: { host: "www.neoteric.no", "sec-fetch-dest": "iframe" },
    });
    expect(cspOf(proxy(req))).toContain(ADMIN);
  });

  it("keeps the baseline hardening in both cases", () => {
    const req = new NextRequest("https://www.neoteric.no/", {
      headers: { host: "www.neoteric.no", "sec-fetch-dest": "document" },
    });
    const csp = cspOf(proxy(req));
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });

  it("sends Vary: Sec-Fetch-Dest, since the policy now depends on it", () => {
    const req = new NextRequest("https://www.neoteric.no/en/about", {
      headers: { host: "www.neoteric.no", "sec-fetch-dest": "document" },
    });
    expect(proxy(req).headers.get("vary")).toBe("Sec-Fetch-Dest");
  });

  it("does not send X-Frame-Options (it cannot express 'only when framed by the CMS')", () => {
    const req = new NextRequest("https://www.neoteric.no/en/about?pbt=tok", {
      headers: { host: "www.neoteric.no", "sec-fetch-dest": "iframe" },
    });
    expect(proxy(req).headers.get("x-frame-options")).toBeNull();
  });
});

describe("the preview bridge and frame-ancestors read the same ADMIN_ORIGINS list", () => {
  it("every listed admin, trimmed, not only the first", () => {
    vi.stubEnv("ADMIN_ORIGINS", " https://cms.example , https://staging-cms.example,");
    expect(adminOriginsFromEnv()).toEqual(["https://cms.example", "https://staging-cms.example"]);
  });

  it("unset is an empty list", () => {
    vi.stubEnv("ADMIN_ORIGINS", "");
    expect(adminOriginsFromEnv()).toEqual([]);
  });
});
