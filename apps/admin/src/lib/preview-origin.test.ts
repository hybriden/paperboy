import { describe, expect, it } from "vitest";
import { PREVIEW_TOKEN_SKEW_MS, isFromPreviewFrame, isPreviewActivity, isPreviewOrigin, originOf, previewOrigin, previewTokenUsable } from "./preview-origin.js";

const frame = {} as Window;
const stranger = {} as Window;

describe("originOf", () => {
  it("extracts the origin of an absolute URL", () => {
    expect(originOf("https://web.example.com/en/about?x=1")).toBe("https://web.example.com");
    expect(originOf("http://localhost:8092/en")).toBe("http://localhost:8092");
  });

  it("keeps a non-default port as part of the origin", () => {
    expect(originOf("https://web.example.com:8443/en")).toBe("https://web.example.com:8443");
  });

  it("returns null for anything unparseable", () => {
    expect(originOf("")).toBeNull();
    expect(originOf(null)).toBeNull();
    expect(originOf(undefined)).toBeNull();
    expect(originOf("/en/about")).toBeNull();
    expect(originOf("not a url")).toBeNull();
  });
});

describe("isPreviewOrigin", () => {
  const preview = "https://web.example.com/en/about";

  it("accepts a message from the preview frontend's origin", () => {
    expect(isPreviewOrigin("https://web.example.com", preview)).toBe(true);
  });

  it("rejects a different origin", () => {
    expect(isPreviewOrigin("https://evil.example.com", preview)).toBe(false);
  });

  it("rejects a scheme or port mismatch on the same host", () => {
    expect(isPreviewOrigin("http://web.example.com", preview)).toBe(false);
    expect(isPreviewOrigin("https://web.example.com:8443", preview)).toBe(false);
  });

  it("rejects a subdomain that merely looks similar", () => {
    expect(isPreviewOrigin("https://web.example.com.evil.test", preview)).toBe(false);
    expect(isPreviewOrigin("https://notweb.example.com", preview)).toBe(false);
  });

  it("fails closed on a missing or opaque event origin", () => {
    expect(isPreviewOrigin(null, preview)).toBe(false);
    expect(isPreviewOrigin(undefined, preview)).toBe(false);
    expect(isPreviewOrigin("", preview)).toBe(false);
    expect(isPreviewOrigin("null", preview)).toBe(false);
    expect(isPreviewOrigin("null", "null")).toBe(false);
  });

  it("fails closed when the preview URL isn't known yet", () => {
    expect(isPreviewOrigin("https://web.example.com", undefined)).toBe(false);
    expect(isPreviewOrigin("https://web.example.com", "")).toBe(false);
  });
});

describe("previewOrigin", () => {
  it("is the origin of the CONFIGURED preview URL", () => {
    expect(previewOrigin({ previewBaseUrl: "https://web.example.com/" })).toBe("https://web.example.com");
  });

  it("is null while the site is unknown — never a guessed host", () => {
    expect(previewOrigin(undefined)).toBeNull();
  });

  it("is null when no preview URL is configured", () => {
    expect(previewOrigin({ previewBaseUrl: "" })).toBeNull();
    expect(previewOrigin({ previewBaseUrl: "not a url" })).toBeNull();
  });
});

describe("isFromPreviewFrame", () => {
  const preview = "https://web.example.com/en/about";

  it("accepts a message from the preview frame's window at the preview origin", () => {
    expect(isFromPreviewFrame({ origin: "https://web.example.com", source: frame }, preview, frame)).toBe(true);
  });

  it("rejects the right origin from the WRONG window", () => {
    expect(isFromPreviewFrame({ origin: "https://web.example.com", source: stranger }, preview, frame)).toBe(false);
    expect(isFromPreviewFrame({ origin: "https://web.example.com", source: null }, preview, frame)).toBe(false);
  });

  it("rejects the right window from the wrong origin (frame navigated away)", () => {
    expect(isFromPreviewFrame({ origin: "https://evil.example.com", source: frame }, preview, frame)).toBe(false);
  });

  it("fails closed while no frame is mounted", () => {
    expect(isFromPreviewFrame({ origin: "https://web.example.com", source: frame }, preview, null)).toBe(false);
    expect(isFromPreviewFrame({ origin: "https://web.example.com", source: frame }, preview, undefined)).toBe(false);
  });
});

describe("isPreviewActivity", () => {
  const preview = "https://web.example.com/en/blog";
  const fromFrame = { origin: "https://web.example.com", source: frame };

  it("counts any paperboy:* message from the preview origin as proof of life", () => {
    expect(isPreviewActivity(fromFrame, preview, frame, { type: "paperboy:preview-ready", version: 1 })).toBe(true);
    expect(isPreviewActivity(fromFrame, preview, frame, { type: "paperboy:rect", field: "body" })).toBe(true);
    expect(isPreviewActivity(fromFrame, preview, frame, { type: "paperboy:edit", field: "title" })).toBe(true);
  });

  it("rejects messages from any other origin or window (trust boundary unchanged)", () => {
    expect(isPreviewActivity({ origin: "https://evil.example.com", source: frame }, preview, frame, { type: "paperboy:preview-ready" })).toBe(false);
    expect(isPreviewActivity({ origin: "null", source: frame }, preview, frame, { type: "paperboy:preview-ready" })).toBe(false);
    expect(isPreviewActivity({ origin: "https://web.example.com", source: stranger }, preview, frame, { type: "paperboy:preview-ready" })).toBe(false);
  });

  it("ignores non-bridge messages (react devtools, ads, random postMessage noise)", () => {
    expect(isPreviewActivity(fromFrame, preview, frame, { type: "webpackWarnings" })).toBe(false);
    expect(isPreviewActivity(fromFrame, preview, frame, "paperboy:preview-ready")).toBe(false);
    expect(isPreviewActivity(fromFrame, preview, frame, { type: 42 })).toBe(false);
    expect(isPreviewActivity(fromFrame, preview, frame, null)).toBe(false);
  });
});

describe("previewTokenUsable", () => {
  const now = 1_700_000_000_000;

  it("accepts a token with comfortable life left", () => {
    expect(previewTokenUsable(now + 10 * 60_000, now)).toBe(true);
  });

  it("rejects an EXPIRED token — framing one drops preview mode silently", () => {
    expect(previewTokenUsable(now - 1, now)).toBe(false);
    expect(previewTokenUsable(now - 20 * 60_000, now)).toBe(false);
  });

  it("rejects a token inside the skew window (it can die mid-load)", () => {
    expect(previewTokenUsable(now + 30_000, now)).toBe(false);
    expect(previewTokenUsable(now + PREVIEW_TOKEN_SKEW_MS, now)).toBe(false);
    expect(previewTokenUsable(now + PREVIEW_TOKEN_SKEW_MS + 1, now)).toBe(true);
  });

  it("rejects a missing or nonsense expiry", () => {
    expect(previewTokenUsable(undefined, now)).toBe(false);
    expect(previewTokenUsable(null, now)).toBe(false);
    expect(previewTokenUsable(Number.NaN, now)).toBe(false);
    expect(previewTokenUsable(Number.POSITIVE_INFINITY, now)).toBe(false);
  });
});
