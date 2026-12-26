import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const DIRECTIVE =
  /^(\/\/\/\s*<reference|\/[/*]\s*(@ts-|eslint|oxlint|prettier-ignore|@vitest-environment|@jsx |[@#]__PURE__|(istanbul|c8|v8) ignore|@license|@preserve|webpack(ChunkName|Ignore):|@vite-ignore)|#\s*(shellcheck |syntax=|requires ))/i;
const WHY = /^\{?(\/\/|#|\/\*|<!--)\s*Why: [^\n]*?((\*\/\}?|-->))?$/;
const OUTSIDE = /^(packages\/db\/migrations\/|.*\.d\.ts$|pnpm-lock\.yaml$)/;
const SKIPPED_FOLDER = /^(\.(?!github$).*|node_modules|dist|build|coverage|playwright-report|test-results|e2e-debug)$/;
const CODE = /\.[cm]?[jt]sx?$/;
const TEXT = /(\.(css|html|sh|ps1|ya?ml|sql)|(^|\/)Dockerfile)$/;

function filesIn(folder = "") {
  return readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIPPED_FOLDER.test(entry.name) ? [] : filesIn(path);
    return entry.isFile() && !OUTSIDE.test(path) && (CODE.test(path) || TEXT.test(path)) ? [path] : [];
  });
}

function scriptKind(path) {
  if (path.endsWith("x")) return ts.ScriptKind.TSX;
  return /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

function inCode(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const found = new Map();
  const jsxText = [];
  const visit = (node) => {
    if (ts.isJSDoc(node)) {
      found.set(node.pos, text.slice(node.pos, node.end));
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxExpression && !node.expression) {
      found.set(node.getStart(file), node.getText(file));
      return;
    }
    const children = node.getChildren(file);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push([node.pos, node.end]);
      return;
    }
    const ranges = [...(ts.getLeadingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.end) ?? [])];
    for (const range of ranges) found.set(range.pos, text.slice(range.pos, range.end));
  };
  visit(file);
  const insideJsxText = (pos, length) => jsxText.some(([start, end]) => pos < end && pos + length > start);
  return [...found].filter(([pos, comment]) => comment.startsWith("{") || !insideJsxText(pos, comment.length)).map(([pos, comment]) => ({ pos, text: comment }));
}

function matchesIn(text, pattern) {
  return [...text.matchAll(pattern)].map((match) => ({ pos: match.index, text: match[0] }));
}

function inLines(path, text) {
  if (path.endsWith(".css")) return matchesIn(text, /\/\*[\s\S]*?\*\//g);
  if (path.endsWith(".html")) return matchesIn(text, /<!--[\s\S]*?-->/g);
  const mark = path.endsWith(".sql") ? /^\s*(--.*)/ : /^\s*(#(?!!).*)/;
  const found = [];
  let pos = 0;
  let endOfText = null;
  for (const line of text.split("\n")) {
    const comment = endOfText === null ? mark.exec(line)?.[1] : undefined;
    if (comment !== undefined) found.push({ pos: pos + line.indexOf(comment), text: comment.trimEnd() });
    if (endOfText !== null) {
      if (line.trim() === endOfText) endOfText = null;
    } else if (path.endsWith(".sh")) {
      endOfText = /<<-?\s*["']?(\w+)["']?/.exec(line)?.[1] ?? null;
    } else if (path.endsWith(".ps1") && /@["']\s*$/.test(line)) {
      endOfText = `${line.trimEnd().at(-1)}@`;
    }
    pos += line.length + 1;
  }
  return found;
}

export function commentsIn(path, text) {
  const found = CODE.test(path) ? inCode(path, text) : inLines(path, text);
  return found.filter((comment) => !DIRECTIVE.test(comment.text)).toSorted((a, b) => a.pos - b.pos);
}

export function forbiddenIn(path, text) {
  const comments = commentsIn(path, text).map((comment) => ({ ...comment, line: text.slice(0, comment.pos).split("\n").length }));
  const lines = new Set(comments.map((comment) => comment.line));
  return comments.filter((comment) => !WHY.test(comment.text) || lines.has(comment.line - 1) || lines.has(comment.line + 1));
}

export function sourceFiles() {
  return filesIn();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = filesIn().flatMap((path) =>
    forbiddenIn(path, readFileSync(join(ROOT, path), "utf8")).map(({ line, text }) => `${path}:${line}: ${text.split("\n")[0].slice(0, 80)}`),
  );
  if (found.length > 0) {
    console.error(`${found.join("\n")}\n\n${found.length} comments. Code carries none (CLAUDE.md): remove them, or write one line that starts with "Why:" where the code can't say it.`);
    process.exitCode = 1;
  }
}
