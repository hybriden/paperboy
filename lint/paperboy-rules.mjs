import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

// Paperboy's own lint rules: what no ready-made rule holds. Who gets access is written in few places, each of
// them tested, and the client's address is read in one.

const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_FOLDERS = new Set(["test", "tests", "e2e", "__tests__", "__mocks__"]);

const partsOf = (context) =>
  relative(context.cwd ?? process.cwd(), context.filename)
    .split(sep)
    .filter(Boolean);
const isTest = (context) =>
  TEST_NAME.test(context.filename) || partsOf(context).some((part) => TEST_FOLDERS.has(part));

// --- the client's address ---------------------------------------------------

// One text, so that the list itself is not six findings.
const ADDRESS_HEADERS = new Set(
  "x-forwarded-for x-real-ip x-client-ip cf-connecting-ip true-client-ip fly-client-ip".split(" "),
);
const ADDRESS_FILE = /^(?:client-(?:address|ip))\./;

const clientAddress = {
  create(context) {
    if (isTest(context) || ADDRESS_FILE.test(basename(context.filename))) return {};
    const look = (node, text) => {
      if (typeof text !== "string" || !ADDRESS_HEADERS.has(text.trim().toLowerCase())) return;
      context.report({
        node,
        message: `Anyone can write the ${text.trim()} header, so it does not say who the client is. Handle the client's address in one place: a file named client-address, which trusts the header only when the request comes from our own proxy.`,
      });
    };
    return {
      Literal: (node) => look(node, node.value),
      TemplateLiteral: (node) => {
        if (node.expressions.length === 0) look(node, node.quasis[0]?.value.cooked);
      },
    };
  },
};

// --- who gets access --------------------------------------------------------

const GRANTS = ["member", "role", "permission", "invit", "grant"];
/** Whether a name is about who gets access: orgMembers, project_members, Invitation, userRoles. */
const grants = (name) =>
  typeof name === "string" &&
  name
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .some((word) => GRANTS.some((grant) => word.toLowerCase().startsWith(grant)));

const DOOR_NAME = /^(?:.+[-.])?access\.[cm]?[jt]sx?$/;
const DOOR_FOLDERS = new Set(["access"]);
const DOOR_MARK = /paperboy-access-door\s+--\s*\p{L}.{2,}/u;

/** A file that may give access: named access, in a folder named so, or marked with a reason. */
function isDoor(context) {
  if (isTest(context) || !SOURCE.test(context.filename)) return false;
  const parts = partsOf(context);
  return (
    DOOR_NAME.test(basename(context.filename)) ||
    parts.slice(0, -1).some((part) => DOOR_FOLDERS.has(part)) ||
    context.sourceCode.getAllComments().some((comment) => DOOR_MARK.test(comment.value))
  );
}

const MODEL_WRITES = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
  "insert",
  "insertMany",
  "save",
]);
const BUILDER_WRITES = new Set([
  "insert",
  "update",
  "delete",
  "insertInto",
  "updateTable",
  "deleteFrom",
  "into",
]);
const DATABASE = /^(?:db|tx|trx|sql|knex|prisma|client|database|conn|connection|pool|orm)$/i;
const SQL_WRITES = [
  /\binsert\s+into\s+["`[]?(?:\w+["`\]]?\.["`[]?)?(\w+)/gi,
  /\bdelete\s+from\s+(?:only\s+)?["`[]?(?:\w+["`\]]?\.["`[]?)?(\w+)/gi,
  /\bupdate\s+(?:only\s+)?["`[]?(?:\w+["`\]]?\.["`[]?)?(\w+)["`\]]?\s+(?:as\s+\w+\s+)?set\b/gi,
];

const nameOf = (node) => {
  if (!node) return undefined;
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && !node.computed) return node.property.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
};

/** The table or model a call writes to, when it gives access. */
function writtenByCall(node) {
  const callee = node.callee;
  if (callee.type !== "MemberExpression" || callee.computed) return undefined;
  const verb = callee.property.name;
  // db.membership.create(...)
  if (MODEL_WRITES.has(verb) && callee.object.type === "MemberExpression") {
    const model = nameOf(callee.object);
    if (grants(model)) return model;
  }
  // db.insert(orgMembers), db.insertInto("org_members")
  if (BUILDER_WRITES.has(verb) && DATABASE.test(nameOf(callee.object) ?? "")) {
    const table = nameOf(node.arguments[0]);
    if (grants(table)) return table;
  }
  return undefined;
}

/** The tables a text of SQL writes to, when they give access. */
function writtenBySql(text) {
  const tables = [];
  for (const shape of SQL_WRITES)
    for (const found of text.matchAll(shape)) if (grants(found[1])) tables.push(found[1]);
  return tables;
}

const accessDoor = {
  create(context) {
    if (isTest(context) || isDoor(context)) return {};
    const say = (node, what) =>
      context.report({
        node,
        message: `${what} decides who gets access. Write to it only in an access file: one named access (or in a folder named so), or one with the comment "paperboy-access-door -- the reason". Everything an access file exports must be named in its test.`,
      });
    const sql = (node, text) => {
      for (const table of writtenBySql(text)) say(node, table);
    };
    return {
      CallExpression(node) {
        const written = writtenByCall(node);
        if (written) say(node, written);
      },
      Literal: (node) => {
        if (typeof node.value === "string") sql(node, node.value);
      },
      TemplateLiteral: (node) =>
        sql(node, node.quasis.map((q) => q.value.cooked ?? "").join(" ? ")),
    };
  },
};

// --- the tests of a file that gives access ----------------------------------

const SKIPPED = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);
const listed = new Map();

function testsUnder(folder, depth) {
  const found = [];
  let entries = [];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (depth > 0 && !SKIPPED.has(entry.name) && !entry.name.startsWith("."))
        found.push(...testsUnder(join(folder, entry.name), depth - 1));
    } else if (TEST_NAME.test(entry.name)) found.push(join(folder, entry.name));
  }
  return found;
}

/** The test files of a source file: by its name, next to it or in a test folder on the way up to the root. */
function testsOf(context) {
  const root = context.cwd ?? process.cwd();
  const name = basename(context.filename).replace(SOURCE, "");
  const mine = (file) => basename(file).startsWith(`${name}.`);
  const here = dirname(context.filename);
  const found = new Set(testsUnder(here, 0).filter(mine));
  for (let at = here; ; at = dirname(at)) {
    for (const folder of TEST_FOLDERS) {
      const key = join(at, folder);
      if (!listed.has(key)) listed.set(key, testsUnder(key, 6));
      for (const file of listed.get(key)) if (mine(file)) found.add(file);
    }
    if (at === root || dirname(at) === at || relative(root, at).startsWith("..")) break;
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** What a file gives others: the names it exports itself. What it passes on from another file, is that file's. */
function exportsOf(node) {
  if (node.source) return [];
  const made = node.declaration;
  if (!made) return (node.specifiers ?? []).map((s) => ({ node: s, name: nameOf(s.exported) }));
  if (made.type === "VariableDeclaration")
    return made.declarations.map((d) => ({ node: d, name: nameOf(d.id) }));
  if (/^TS(?:Type|Interface|Enum|Module)/.test(made.type)) return [];
  return [{ node: made, name: nameOf(made.id) }];
}

const accessTested = {
  create(context) {
    if (!isDoor(context)) return {};
    const tests = testsOf(context);
    const text = tests.map(read).join("\n");
    const name = basename(context.filename).replace(SOURCE, "");
    let said = false;
    return {
      ExportNamedDeclaration(node) {
        for (const made of exportsOf(node)) {
          if (!made.name) continue;
          if (tests.length === 0) {
            if (said) return;
            said = true;
            context.report({
              node: made.node,
              message: `This file decides who gets access but has no test. Write ${name}.test with a test for each thing the file exports: that whoever should have access gets it, and that whoever should not is refused.`,
            });
          } else if (!new RegExp(`(?<![\\w$])${made.name}(?![\\w$])`).test(text))
            context.report({
              node: made.node,
              message: `${made.name} decides who gets access but is not named in ${tests.map((t) => basename(t)).join(", ")}. Write a test showing that whoever should not have access is refused.`,
            });
        }
      },
    };
  },
};

export default {
  meta: { name: "paperboy" },
  rules: {
    "client-address": clientAddress,
    "access-door": accessDoor,
    "access-tested": accessTested,
  },
};
