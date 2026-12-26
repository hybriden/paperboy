import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeliveryContent } from "@paperboycms/client";
import { Renderer } from "./Renderer";

function page(data: Record<string, unknown>, fieldTypes: Record<string, string> = {}): DeliveryContent {
  return {
    documentId: "doc1",
    type: "StandardPage",
    kind: "page",
    locale: "en",
    name: "Test",
    slug: "test",
    urlPath: "/test",
    cv: 1,
    data,
    fieldTypes,
    seo: null,
  };
}

const linkDoc = (href: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "click me", marks: [{ type: "link", attrs: { href } }] }] }],
});

describe("Renderer — richtext link href is scheme-guarded", () => {
  it("neutralises a data: href on a richtext link mark (React does not block this scheme)", () => {
    const html = renderToStaticMarkup(
      <Renderer content={page({ heading: "Hi", body: linkDoc("data:text/html,<script>alert(1)</script>"), mainArea: [] }, { body: "richtext" })} preview />,
    );
    expect(html).toContain("click me");
    expect(html).not.toContain("data:text/html");
    expect(html).toContain('href="#"');
  });

  it("preserves a normal https href", () => {
    const html = renderToStaticMarkup(
      <Renderer content={page({ heading: "Hi", body: linkDoc("https://example.com/ok"), mainArea: [] }, { body: "richtext" })} preview />,
    );
    expect(html).toContain('href="https://example.com/ok"');
  });
});
