import { describe, expect, it } from "vitest";
import { commentsIn, forbiddenIn } from "../../../lint/comments.mjs";

const textsIn = (path: string, text: string) => commentsIn(path, text).map((comment) => comment.text);

describe("the comment check in pnpm lint", () => {
  it("finds comments in code, but not inside strings or JSX text", () => {
    expect(textsIn("a.ts", 'const a = "// no"; // yes\n/* and */ const b = 1;')).toEqual(["// yes", "/* and */"]);
    expect(textsIn("a.tsx", "const x = <p>https://no {/* yes */}</p>; // and")).toEqual(["{/* yes */}", "// and"]);
  });

  it("finds JSDoc, with and without tags", () => {
    expect(textsIn("a.ts", "/** Plain. */\nexport const a = 1;\n/** @param b x */\nfunction f(b: string) { return b; }")).toHaveLength(2);
  });

  it("finds comments in scripts, but not in the shebang or a heredoc", () => {
    expect(textsIn("a.sh", '#!/bin/sh\n# yes\necho "#no"\ncat <<EOF\n# no\nEOF\n# and')).toEqual(["# yes", "# and"]);
    expect(textsIn("a.ps1", '# yes\n$t = @"\n# no\n"@\n# and')).toEqual(["# yes", "# and"]);
    expect(textsIn("a.yml", "# yes\nrun: x")).toEqual(["# yes"]);
    expect(textsIn("a.css", "/* yes */ a { color: red }")).toEqual(["/* yes */"]);
  });

  it("allows tool directives and one single-line Why", () => {
    expect(forbiddenIn("a.ts", "// oxlint-disable-next-line no-eval -- reason\nx();\n// Why: the server closes idle sockets.\ny();")).toEqual([]);
    expect(forbiddenIn("a.tsx", "const x = <p>{/* Why: Safari drops the focus. */}</p>;")).toEqual([]);
  });

  it("refuses a Why that spans lines or stands next to another comment", () => {
    expect(forbiddenIn("a.ts", "/* Why: two\nlines */\nx();")).toHaveLength(1);
    expect(forbiddenIn("a.ts", "// Why: one.\n// Why: two.\nx();")).toHaveLength(2);
  });
});
