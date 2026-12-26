import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { loadEnv, parseTrustProxy } from "../src/env.js";

const base = {
  DATABASE_URL: "postgresql://paperboy:paperboy@localhost:5433/paperboy",
  NODE_ENV: "production" as const,
  COOKIE_SECURE: "true" as const,
};
const STRONG_SESSION = "a-genuinely-strong-session-secret-value";
const STRONG_CSRF = "a-genuinely-strong-csrf-secret-value-x";

describe("loadEnv production secret guard", () => {
  it("refuses the docker-compose prod-*-please-override SESSION_SECRET default", () => {
    expect(() =>
      loadEnv({ ...base, SESSION_SECRET: "prod-session-secret-please-override-32+chars", CSRF_SECRET: STRONG_CSRF }),
    ).toThrow(/SESSION_SECRET|CSRF_SECRET/);
  });

  it("refuses the docker-compose prod-*-please-override CSRF_SECRET default", () => {
    expect(() =>
      loadEnv({ ...base, SESSION_SECRET: STRONG_SESSION, CSRF_SECRET: "prod-csrf-secret-please-override-32+chars" }),
    ).toThrow(/SESSION_SECRET|CSRF_SECRET/);
  });

  it("still refuses the .env.example dev-* defaults (regression)", () => {
    expect(() => loadEnv({ ...base })).toThrow(/SESSION_SECRET|CSRF_SECRET/);
  });

  it("accepts genuinely strong secrets in production", () => {
    expect(() =>
      loadEnv({ ...base, SESSION_SECRET: STRONG_SESSION, CSRF_SECRET: STRONG_CSRF }),
    ).not.toThrow();
  });
});

describe("loadEnv production guard on MFA_SECRET", () => {
  const strong = { SESSION_SECRET: STRONG_SESSION, CSRF_SECRET: STRONG_CSRF };

  it("refuses the exact placeholder found on the live box", () => {
    expect(() =>
      loadEnv({ ...base, ...strong, MFA_SECRET: "prod-session-secret-please-override-32+chars" }),
    ).toThrow(/MFA_SECRET/);
  });

  it("refuses a change-me placeholder MFA_SECRET", () => {
    expect(() => loadEnv({ ...base, ...strong, MFA_SECRET: "dev-mfa-secret-change-me-please-32x" })).toThrow(
      /MFA_SECRET/,
    );
  });

  it("accepts a genuinely strong MFA_SECRET", () => {
    expect(() =>
      loadEnv({ ...base, ...strong, MFA_SECRET: "a-genuinely-strong-mfa-secret-value-x" }),
    ).not.toThrow();
  });

  it("treats an empty MFA_SECRET as unset — compose ships `MFA_SECRET: ${MFA_SECRET:-}`", () => {
    expect(() => loadEnv({ ...base, ...strong, MFA_SECRET: "" })).not.toThrow();
  });

  it("refuses a too-short MFA_SECRET in any environment", () => {
    expect(() => loadEnv({ ...base, ...strong, MFA_SECRET: "short" })).toThrow();
  });
});

describe("loadEnv production guard on PREVIEW_SECRET", () => {
  const strong = { SESSION_SECRET: STRONG_SESSION, CSRF_SECRET: STRONG_CSRF };

  it("refuses the docker-compose please-override placeholder", () => {
    expect(() =>
      loadEnv({ ...base, ...strong, PREVIEW_SECRET: "prod-preview-secret-please-override-32+chars" }),
    ).toThrow(/PREVIEW_SECRET/);
  });

  it("refuses a change-me placeholder PREVIEW_SECRET", () => {
    expect(() => loadEnv({ ...base, ...strong, PREVIEW_SECRET: "dev-preview-secret-change-me-please-32x" })).toThrow(
      /PREVIEW_SECRET/,
    );
  });

  it("accepts a genuinely strong PREVIEW_SECRET", () => {
    expect(() =>
      loadEnv({ ...base, ...strong, PREVIEW_SECRET: "a-genuinely-strong-preview-secret-value" }),
    ).not.toThrow();
  });

  it("treats an empty PREVIEW_SECRET as unset (preview disabled, boot allowed)", () => {
    expect(() => loadEnv({ ...base, ...strong, PREVIEW_SECRET: "" })).not.toThrow();
  });

  it("refuses a too-short PREVIEW_SECRET in any environment", () => {
    expect(() => loadEnv({ ...base, ...strong, PREVIEW_SECRET: "short" })).toThrow();
  });
});

describe("parseTrustProxy (M9: configurable trusted-proxy boundary)", () => {
  it("maps true/false to booleans", () => {
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("false")).toBe(false);
  });
  it("REFUSES a hop count and teaches the replacement", () => {
    expect(() => parseTrustProxy("1")).toThrow(/hop count/i);
    expect(() => parseTrustProxy("2")).toThrow(/TRUST_PROXY/);
    expect(() => parseTrustProxy("1")).toThrow(/GHSA-3m5p-2c4r-xxw2/);
    expect(() => parseTrustProxy("1")).toThrow(/uniquelocal|CIDR/);
  });

  it("keeps the address-validating forms usable", () => {
    expect(parseTrustProxy("uniquelocal")).toEqual(["uniquelocal"]);
    expect(parseTrustProxy("10.0.0.0/8")).toEqual(["10.0.0.0/8"]);
  });

  it("the shipped defaults are values fastify accepts", () => {
    for (const shipped of ["uniquelocal", "false", "10.0.0.0/8, 172.16.0.0/12"]) {
      expect(() => Fastify({ logger: false, trustProxy: parseTrustProxy(shipped) }).close()).not.toThrow();
    }
  });
  it("maps a CSV to a trimmed list of trusted proxies", () => {
    expect(parseTrustProxy("10.0.0.0/8, 172.16.0.0/12")).toEqual(["10.0.0.0/8", "172.16.0.0/12"]);
  });
});

describe("loadEnv: DATABASE_POOL_MAX", () => {
  const ok = { DATABASE_URL: "postgresql://paperboy:paperboy@localhost:5433/paperboy", NODE_ENV: "test" as const };

  it("defaults to 10 and accepts 1..100", () => {
    expect(loadEnv({ ...ok }).DATABASE_POOL_MAX).toBe(10);
    expect(loadEnv({ ...ok, DATABASE_POOL_MAX: "25" }).DATABASE_POOL_MAX).toBe(25);
  });

  it("refuses 0, 101 and a non-integer", () => {
    expect(() => loadEnv({ ...ok, DATABASE_POOL_MAX: "0" })).toThrow();
    expect(() => loadEnv({ ...ok, DATABASE_POOL_MAX: "101" })).toThrow();
    expect(() => loadEnv({ ...ok, DATABASE_POOL_MAX: "2.5" })).toThrow();
  });
});

describe("loadEnv: CORS_ORIGIN is normalised to an origin", () => {
  const ok = { DATABASE_URL: "postgresql://paperboy:paperboy@localhost:5433/paperboy", NODE_ENV: "test" as const };

  it("a trailing slash or path is dropped so the browser's Origin header compares equal", () => {
    expect(loadEnv({ ...ok, CORS_ORIGIN: "https://cms.example.com/" }).CORS_ORIGIN).toBe("https://cms.example.com");
    expect(loadEnv({ ...ok, CORS_ORIGIN: "https://cms.example.com/admin" }).CORS_ORIGIN).toBe("https://cms.example.com");
    expect(loadEnv({ ...ok, CORS_ORIGIN: "http://localhost:8090" }).CORS_ORIGIN).toBe("http://localhost:8090");
  });

  it("refuses a value that is not a URL", () => {
    expect(() => loadEnv({ ...ok, CORS_ORIGIN: "cms.example.com" })).toThrow(/CORS_ORIGIN/);
  });
});
