import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeliveryContent } from "@paperboycms/client";
import { Renderer } from "./Renderer";

function page(data: Record<string, unknown>, fieldTypes: Record<string, string> = {}): DeliveryContent {
  const types = { mainArea: "contentArea", ...fieldTypes };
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
    fieldTypes: types,
    seo: null,
  };
}

describe("Renderer — content-area drop targets (preview on-page editing)", () => {
  it("renders a clickable empty-area target in preview, named after the area field", () => {
    const html = renderToStaticMarkup(<Renderer content={page({ heading: "Hi", mainArea: [] })} preview />);
    expect(html).toContain('data-pb-area="mainArea"');
    expect(html).not.toContain('data-pb-area="true"');
    expect(html).toContain('data-pb-field="mainArea"');
  });

  it("does NOT render the empty-area placeholder on the public (non-preview) page", () => {
    const html = renderToStaticMarkup(<Renderer content={page({ heading: "Hi", mainArea: [] })} />);
    expect(html).not.toContain("data-pb-area");
  });

  it("wraps a POPULATED area in a data-pb-area drop zone in preview", () => {
    const html = renderToStaticMarkup(
      <Renderer
        content={page({
          heading: "Hi",
          mainArea: [{ blockType: "CardBlock", display: "automatic", shared: false, data: { title: "Card A" } }],
        })}
        preview
      />,
    );
    expect(html).toContain("Card A");
    expect(html).toContain('data-pb-area="mainArea"');
  });

  it("keeps the public (non-preview) page free of editor markers for populated areas", () => {
    const html = renderToStaticMarkup(
      <Renderer
        content={page({
          heading: "Hi",
          mainArea: [{ blockType: "CardBlock", display: "automatic", shared: false, data: { title: "Card A" } }],
        })}
      />,
    );
    expect(html).toContain("Card A");
    expect(html).not.toContain("data-pb-area");
  });

  it("renders a clickable placeholder for an applicable empty richtext field in preview", () => {
    const html = renderToStaticMarkup(<Renderer content={page({ heading: "Hi", intro: null, mainArea: [] }, { intro: "richtext" })} preview />);
    expect(html).toContain('data-pb-field="intro"');
    expect(html).toContain("Empty intro");
  });

  it("does NOT render an empty-field placeholder on the public page (field absent)", () => {
    const html = renderToStaticMarkup(<Renderer content={page({ heading: "Hi", mainArea: [] })} />);
    expect(html).not.toContain('data-pb-field="intro"');
    expect(html).not.toContain("Empty intro");
  });

  it("renders the field content (no placeholder) when the richtext is non-empty", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Real intro copy" }] }] };
    const html = renderToStaticMarkup(<Renderer content={page({ heading: "Hi", intro: doc, mainArea: [] })} preview />);
    expect(html).toContain("Real intro copy");
    expect(html).not.toContain("Empty intro");
    expect(html).toContain('data-pb-field="intro"');
  });
});
