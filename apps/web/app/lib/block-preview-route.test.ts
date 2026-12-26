import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  draftMode: async () => ({ isEnabled: false }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("./delivery", () => ({
  fetchById: vi.fn(() => {
    throw new Error("fetchById must not run before the preview gate");
  }),
}));

import BlockPreviewPage from "../[locale]/preview/block/[documentId]/page";
import { fetchById } from "./delivery";
import { standaloneAreaBlock } from "./standalone-block";

describe("standalone block preview route — auth gate", () => {
  it("404s without preview credentials, before any delivery fetch", async () => {
    await expect(
      BlockPreviewPage({
        params: Promise.resolve({ locale: "en", documentId: "blk1" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(fetchById).not.toHaveBeenCalled();
  });

  it("404s when the pb secret is wrong (constant-time compare, no fetch)", async () => {
    await expect(
      BlockPreviewPage({
        params: Promise.resolve({ locale: "en", documentId: "blk1" }),
        searchParams: Promise.resolve({ pb: "not-the-secret" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(fetchById).not.toHaveBeenCalled();
  });

  it("with valid credentials it fetches through the PREVIEW client (drafts perspective)", async () => {
    vi.mocked(fetchById).mockResolvedValueOnce({
      documentId: "blk1",
      type: "HeroBlock",
      kind: "block",
      locale: "en",
      name: "A hero",
      slug: null,
      urlPath: null,
      cv: 1,
      data: {},
      fieldTypes: {},
      seo: null,
    } as never);
    await BlockPreviewPage({
      params: Promise.resolve({ locale: "en", documentId: "blk1" }),
      searchParams: Promise.resolve({ pb: "dev-preview-secret-change-me" }),
    });
    expect(fetchById).toHaveBeenCalledWith("blk1", "en", true);
  });

  it("the wrapper supplies every field the AreaBlock content contract declares", () => {
    const b = standaloneAreaBlock({
      documentId: "blk1",
      type: "HeroBlock",
      kind: "block",
      locale: "en",
      name: "A hero",
      slug: null,
      urlPath: null,
      cv: 1,
      data: {},
      fieldTypes: {},
      seo: null,
    } as never);
    expect(Object.keys(b.content ?? {}).sort()).toEqual(
      ["data", "documentId", "fieldTypes", "form", "kind", "name", "type", "urlPath"].sort(),
    );
  });
});
