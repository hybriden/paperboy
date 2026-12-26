import { FieldDef, coerceFieldValue } from "@paperboy/shared";
import { describe, expect, it } from "vitest";

const SIZE = 100_000;
const body = FieldDef.parse({ name: "body", displayName: "Body", type: "richtext" });
const savedAs = (markdown: string) => coerceFieldValue(body, markdown);
const contentOf = (markdown: string) => (savedAs(markdown) as { content: unknown[] }).content;

describe("Markdown to rich text takes time proportional to the text", () => {
  it.each([
    ["unclosed brackets", "[".repeat(SIZE)],
    ["unclosed link targets", "[a](".repeat(SIZE / 4)],
    ["brackets before a link target", `${"[".repeat(SIZE)}](x`],
    ["a heading of spaces with line separators", `# ${" ".repeat(SIZE)}\u2028x\u2028y`],
  ])("%s", (_name, markdown) => {
    const start = performance.now();
    savedAs(markdown);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("still reads links, headings and brackets in text", () => {
    const text = (value: string, href?: string) => ({ type: "text", text: value, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
    expect(contentOf("## Title  here\n\n[a [b](https://x.test/?q[]=1) c")).toEqual([
      { type: "heading", attrs: { level: 2 }, content: [text("Title  here")] },
      { type: "paragraph", content: [text("[a "), text("b", "https://x.test/?q[]=1"), text(" c")] },
    ]);
    expect(contentOf("#  ")).toHaveLength(1);
  });
});
