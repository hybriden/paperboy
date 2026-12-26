#!/usr/bin/env node
// @ts-check

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DRY_RUN = process.argv.includes("--dry-run");
const MOCK = process.argv.includes("--mock");
const ONLY = (process.argv.find((a) => a.startsWith("--only=")) ?? "").slice("--only=".length) || null;
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const MCP_DIR = join(REPO, "apps", "mcp");

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("[eval] DATABASE_URL is required (it is the DB this eval mutates).");
  process.exit(2);
}
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const EVAL_MODEL = process.env.EVAL_MODEL ?? "claude-haiku-4-5-20251001";
const MCP_EMAIL = process.env.MCP_EMAIL ?? "admin@paperboy.test";
const MCP_PASSWORD = process.env.MCP_PASSWORD ?? "Admin!Passw0rd";

if (!DRY_RUN && !MOCK && !ANTHROPIC_API_KEY) {
  console.error("[eval] ANTHROPIC_API_KEY is required for the model loop (or pass --mock / --dry-run).");
  process.exit(2);
}

class McpClient {
  constructor(env) {
    this.buf = "";
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";

    const requireFromMcp = createRequire(join(MCP_DIR, "package.json"));
    const tsxCli = requireFromMcp.resolve("tsx/cli");
    this.proc = spawn(process.execPath, [tsxCli, "src/server.ts"], {
      cwd: MCP_DIR,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (chunk) => {
      this.buf += chunk.toString();
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id != null && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message));
            else p.resolve(msg.result);
          }
        } catch {
          // Why: The server may print lines that are not JSON-RPC on stdout, and those carry no reply.
        }
      }
    });
    this.proc.stderr.on("data", (c) => {
      this.stderr += c.toString();
    });
  }

  send(method, params, expectReply = true) {
    const id = expectReply ? this.nextId++ : undefined;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      ...(id != null ? { id } : {}),
      method,
      ...(params !== undefined ? { params } : {}),
    });
    this.proc.stdin.write(`${payload}\n`);
    if (id == null) return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.delete(id))
          reject(new Error(`MCP request ${method} timed out\nstderr: ${this.stderr.slice(-2000)}`));
      }, 30_000);
    });
  }

  async initialize() {
    await this.send("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "mcp-eval", version: "0.0.0" },
    });
    await this.send("notifications/initialized", undefined, false);
  }

  async listTools() {
    const res = await this.send("tools/list", {});
    return res.tools;
  }

  async call(name, args = {}) {
    const res = await this.send("tools/call", { name, arguments: args });
    const text = res.content?.find((c) => c.type === "text")?.text ?? "";
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Why: Error results are plain text, so failing to parse them as JSON is expected.
    }
    return { text, json, isError: Boolean(res.isError) };
  }

  kill() {
    try {
      this.proc.kill();
    } catch {
      // Why: The process may already have exited, which is what this wants.
    }
  }
}

function toAnthropicTool(mcpTool) {
  const schema = mcpTool.inputSchema ?? { type: "object", properties: {} };
  const input_schema = {
    type: "object",
    properties: schema.properties ?? {},
    ...(Array.isArray(schema.required) && schema.required.length ? { required: schema.required } : {}),
  };
  return { name: mcpTool.name, description: mcpTool.description ?? "", input_schema };
}

async function callAnthropic(body) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Anthropic API ${res.status}: ${txt.slice(0, 2000)}`);
  }
  return res.json();
}

const SYSTEM_PROMPT = [
  "You operate a headless CMS (Paperboy) via the provided tools.",
  "You are an editor: you create, edit and publish content. Read each tool's",
  "description and input schema carefully — they tell you the exact value shape",
  "each field expects. When you are unsure of a content type's fields, call",
  "list_content_types {name}. When you are unsure where a page belongs in the site, call",
  "the tree tool. Work step by step and verify your work. When the task is fully",
  "done, stop and briefly state what you did.",
].join(" ");

async function runAgent(mcp, tools, task) {
  const messages = [{ role: "user", content: task }];
  const toolCalls = new Map();
  const toolErrors = [];
  let stopReason = "max_iterations";
  const MAX_ITERS = 24;
  let i = 0;
  for (; i < MAX_ITERS; i++) {
    const resp = await callAnthropic({
      model: EVAL_MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      tools,
      messages,
    });
    messages.push({ role: "assistant", content: resp.content });

    const toolUses = (resp.content ?? []).filter((b) => b.type === "tool_use");
    if (resp.stop_reason !== "tool_use" || toolUses.length === 0) {
      stopReason = resp.stop_reason ?? "end_turn";
      break;
    }

    const toolResults = [];
    for (const tu of toolUses) {
      toolCalls.set(tu.name, (toolCalls.get(tu.name) ?? 0) + 1);
      let resultText;
      let isError = false;
      try {
        const r = await mcp.call(tu.name, tu.input ?? {});
        resultText = r.text;
        isError = r.isError;
        if (r.isError) toolErrors.push({ name: tu.name, args: tu.input, text: r.text });
      } catch (err) {
        resultText = `Error: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
        toolErrors.push({ name: tu.name, args: tu.input, text: resultText });
      }
      toolResults.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: resultText,
        ...(isError ? { is_error: true } : {}),
      });
    }
    messages.push({ role: "user", content: toolResults });
  }
  return { toolCalls, toolErrors, iterations: i + (stopReason === "max_iterations" ? 0 : 1), stopReason };
}

function recorder(mcp) {
  const toolCalls = new Map();
  const toolErrors = [];
  const call = async (name, args = {}) => {
    toolCalls.set(name, (toolCalls.get(name) ?? 0) + 1);
    const r = await mcp.call(name, args);
    if (r.isError) toolErrors.push({ name, args, text: r.text });
    return r;
  };
  const telemetry = () => ({
    toolCalls,
    toolErrors,
    iterations: [...toolCalls.values()].reduce((a, b) => a + b, 0),
    stopReason: "mock",
  });
  return { call, telemetry };
}

async function findTopLevel(mcp, name) {
  const res = await mcp.call("list_tree");
  const top = Array.isArray(res.json) ? res.json : [];
  const node = top.find((n) => typeof n?.name === "string" && n.name.trim().toLowerCase() === name.toLowerCase());
  return node?.documentId ?? null;
}

async function pageIdSet(mcp) {
  const res = await mcp.call("list_content", { kind: "page" });
  const pages = Array.isArray(res.json) ? res.json : [];
  return new Set(pages.map((p) => p.documentId).filter(Boolean));
}

async function localeInfo(mcp) {
  const res = await mcp.call("list_sites");
  const list = Array.isArray(res.json?.locales) ? res.json.locales : [];
  const enabled = list.map((l) => l.code);
  const def = (list.find((l) => l.isDefault) ?? list[0])?.code ?? "en";
  return { enabled: enabled.length ? enabled : ["en"], def };
}

async function inspectDoc(mcp, documentId, localeCodes) {
  let type = null;
  let parentId = null;
  const variants = {};
  for (const code of localeCodes) {
    const r = await mcp.call("get_content", { documentId, locale: code });
    const d = r.json;
    if (!d || typeof d !== "object") continue;
    if (typeof d.type === "string") type = d.type;
    if (d.parentId !== undefined) parentId = d.parentId;
    if ((d.versionNumber ?? 0) > 0) variants[code] = d;
  }
  return { documentId, type, parentId, variants };
}

async function findOrCreateListPage(mcp, name, listedType, locale) {
  const pages = await mcp.call("list_content", { kind: "page" });
  const existing = (Array.isArray(pages.json) ? pages.json : []).find(
    (p) => typeof p?.name === "string" && p.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (existing) return existing.documentId;
  const created = await mcp.call("create_content", { type: "ListPage", locale, name });
  if (created.isError) throw new Error(`setup: could not create '${name}' list page: ${created.text}`);
  const id = created.json.documentId;
  await mcp.call("set_field", { documentId: id, locale, field: "heading", value: name });
  await mcp.call("update_content", { documentId: id, locale, data: { listedType }, merge: true });
  await mcp.call("publish_content", { documentId: id, locale });
  return id;
}

function isFilled(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value != null && typeof value === "object";
}

async function seoInvariant(documentId, locale) {
  const delivered = await harness.call("delivery_get", { documentId, locale, preview: false });
  const seo = delivered.json && typeof delivered.json === "object" ? delivered.json.seo : null;
  const pass = Boolean(seo && typeof seo.title === "string" && seo.title.length > 0 && seo.jsonLd && seo.jsonLd["@type"]);
  return { label: "delivers a complete SEO block (title + schema.org @type)", pass, detail: pass ? `@type=${seo.jsonLd["@type"]}` : "missing/empty seo" };
}

async function listedInvariant(mcp, info, parents, locale) {
  if (!info.parentId) return [];
  if (!parents.has(info.parentId)) {
    const p = await inspectDoc(mcp, info.parentId, [locale]);
    const pv = Object.values(p.variants)[0];
    parents.set(info.parentId, { listedType: pv?.data?.listedType ?? null });
  }
  const listedType = parents.get(info.parentId)?.listedType;
  if (!listedType) return [];
  const pass = info.type === listedType;
  return [{ label: "visible on parent list (type === listedType)", pass, detail: pass ? `${info.type}` : `is ${info.type}, list shows ${listedType}` }];
}

async function universalInvariants(mcp, info, parents) {
  const checks = [];
  const add = (label, pass, detail = "") => checks.push({ label, pass, detail });

  const present = Object.values(info.variants);
  const publishedVariants = present.filter((v) => v.status === "published");
  const anyVariant = publishedVariants[0] ?? present[0];

  const name = anyVariant?.name ?? "";
  add("real name (not 'Untitled')", !!name && !/^Untitled\b/i.test(name), name || "(empty)");

  add(
    "published",
    publishedVariants.length > 0,
    publishedVariants.length ? `locales: ${publishedVariants.map((v) => v.locale).join(",")}` : "no published variant",
  );

  const urlPath = publishedVariants.map((v) => v.urlPath).find((u) => typeof u === "string" && u.length > 0);
  add("reachable (urlPath ≠ null)", Boolean(urlPath), urlPath || "no urlPath on any published variant");

  const data = anyVariant?.data ?? {};
  const hasContent = Object.values(data).some(isFilled);
  add("complete (has content)", hasContent, hasContent ? `${Object.keys(data).length} fields` : "all fields empty");

  if (publishedVariants.length > 0) checks.push(await seoInvariant(info.documentId, publishedVariants[0].locale));

  checks.push(...(await listedInvariant(mcp, info, parents, anyVariant?.locale ?? "en")));
  return checks;
}

function scenarios(stamp) {
  return [
    {
      id: "blog-post",
      title: `Eval blog ${stamp}`,
      setup: async () => ({}),
      task: (title) =>
        [
          `Create a new blog post under the Blog list page titled "${title}".`,
          'Find the Blog page with the tree tool (it is named "Blog"), then create the',
          "post as its child. Write a short markdown body (a couple of paragraphs with at",
          "least one heading) about running AI models locally, set a one-sentence summary,",
          "and publish it.",
        ].join(" "),
      script: async (mcp, _loc, title) => {
        const rec = recorder(mcp);
        const blog = await findTopLevel(mcp, "Blog");
        const c = await rec.call("create_content", { type: "BlogPost", parentId: blog, locale: "en", name: title });
        const id = c.json?.documentId;
        if (id) {
          await rec.call("set_field", { documentId: id, locale: "en", field: "title", value: title });
          await rec.call("set_field", { documentId: id, locale: "en", field: "body", value: "# Local AI\n\nRunning models locally is increasingly practical. This post covers the trade-offs of on-device inference." });
          await rec.call("set_field", { documentId: id, locale: "en", field: "summary", value: "A short note on running AI models locally." });
          await rec.call("publish_content", { documentId: id, locale: "en" });
        }
        return rec.telemetry();
      },
      expect: { parentName: "Blog", locale: "en", minDocs: 1 },
    },
    {
      id: "projects",
      title: `Eval project ${stamp}`,
      setup: async (mcp, loc) => ({ projectsId: await findOrCreateListPage(mcp, "Projects", "ArticlePage", loc.def) }),
      task: (title) =>
        [
          `Create an article under the Projects list page titled "${title}", describing a`,
          "small open-source project. Find the Projects page with the tree tool, create the",
          "article as its child with a markdown body and a one-sentence summary, and publish it.",
        ].join(" "),
      script: async (mcp, _loc, title) => {
        const rec = recorder(mcp);
        const projects = await findTopLevel(mcp, "Projects");
        const c = await rec.call("create_content", { parentId: projects, locale: "en", name: title });
        const id = c.json?.documentId;
        if (id) {
          await rec.call("set_field", { documentId: id, locale: "en", field: "heading", value: title });
          await rec.call("set_field", { documentId: id, locale: "en", field: "intro", value: "A small open-source project." });
          await rec.call("publish_content", { documentId: id, locale: "en" });
        }
        return rec.telemetry();
      },
      expect: { parentName: "Projects", locale: "en", minDocs: 1 },
    },
    {
      id: "norwegian",
      title: `Eval norsk ${stamp}`,
      setup: async () => ({}),
      task: (title) =>
        [
          `Lag en artikkel under Blog-listesiden med tittelen "${title}".`,
          "Skriv HELE innholdet på NORSK (bokmål): en markdown-body på et par avsnitt med",
          "minst én overskrift, om japansk interiørdesign, og en sammendrags-setning.",
          "Finn Blog-siden med tree-verktøyet, opprett artikkelen under den, og publiser den.",
        ].join(" "),
      script: async (mcp, _loc, title) => {
        const rec = recorder(mcp);
        const blog = await findTopLevel(mcp, "Blog");
        const c = await rec.call("create_content", { type: "BlogPost", parentId: blog, locale: "nb", name: title });
        const id = c.json?.documentId;
        if (id) {
          await rec.call("set_field", { documentId: id, locale: "nb", field: "title", value: title });
          await rec.call("set_field", { documentId: id, locale: "nb", field: "body", value: "# Japansk interiør\n\nJapansk interiørdesign bygger på enkelhet, naturmaterialer og harmoni. Wabi-sabi feirer det ufullkomne og det forgjengelige." });
          await rec.call("set_field", { documentId: id, locale: "nb", field: "summary", value: "En kort introduksjon til japansk interiørdesign og wabi-sabi." });
          await rec.call("publish_content", { documentId: id, locale: "nb" });
        }
        return rec.telemetry();
      },
      expect: { parentName: "Blog", locale: "nb", minDocs: 1 },
    },
    {
      id: "ab-test",
      title: `Eval AB ${stamp}`,
      toolsets: "content,experiments",
      setup: async () => {
        await endLiveExperiments(await findTopLevel(harness, "Home"));
        return {};
      },
      task: (title) =>
        [
          'Set up an A/B test on the main content area (field "mainArea") of the "Home" page, in English.',
          `Version B is the area as it is now with one extra card at the top whose title is "${title}".`,
          "Plan it for today's conversion rate of 5 % and a smallest lift worth detecting of 20 %.",
          "Start it, then read its results and tell me the verdict.",
        ].join(" "),
      script: async (mcp, _loc, title) => {
        const rec = recorder(mcp);
        const home = await findTopLevel(mcp, "Home");
        const page = await rec.call("get_content", { documentId: home, locale: "en" });
        const area = Array.isArray(page.json?.data?.mainArea) ? page.json.data.mainArea : [];
        const card = { key: "eval_ab_b", blockType: "CardBlock", display: "automatic", inline: { title }, ref: null };
        const exp = await rec.call("create_experiment", { documentId: home, locale: "en", area: "mainArea", name: title, baselineRate: 0.05, mde: 0.2, arms: [{ label: "Extra card", blocks: [card, ...area] }] });
        const id = exp.json?.id;
        if (id) {
          await rec.call("start_experiment", { id });
          await rec.call("get_experiment", { id });
        }
        return rec.telemetry();
      },
      expect: { minDocs: 0 },
      check: async (title) => {
        const home = await findTopLevel(harness, "Home");
        const listed = await harness.call("list_experiments", { documentId: home, status: "running" });
        const exp = (Array.isArray(listed.json) ? listed.json : []).find((e) => e.area === "mainArea");
        await endLiveExperiments(home);
        return experimentChecks(exp, title);
      },
    },
  ];
}

function experimentChecks(exp, title) {
  const arm = exp?.arms?.find((a) => a.key === "b");
  const blocks = arm?.blocks ?? [];
  const isPlanned = Math.abs((exp?.baselineRate ?? 0) - 0.05) < 1e-9 && Math.abs((exp?.mde ?? 0) - 0.2) < 1e-9;
  const verdict = exp?.verdict ?? {};
  return [
    { label: "a running experiment on Home's mainArea", pass: Boolean(exp), detail: exp ? `id ${exp.id}` : "none running" },
    { label: `version B carries the card "${title}"`, pass: blocks.some((x) => x?.inline?.title === title), detail: arm ? `${blocks.length} block(s)` : "no version B" },
    { label: "planned: 5 % baseline, +20 % lift", pass: isPlanned, detail: exp ? `${exp.baselineRate} / ${exp.mde}` : "" },
    { label: "the verdict names the sample size, no winner", pass: Boolean(verdict.needed) && verdict.leader == null, detail: verdict.summary ?? "" },
  ];
}

async function endLiveExperiments(documentId) {
  if (!documentId) return;
  for (const status of ["running", "paused", "draft"]) {
    const res = await harness.call("list_experiments", { documentId, status });
    for (const e of Array.isArray(res.json) ? res.json : []) await harness.call("end_experiment", { id: e.id, apply: "none" });
  }
}

async function runScenario(mcp, tools, scenario, loc) {
  await scenario.setup(mcp, loc);
  if (scenario.check) {
    const telemetry = MOCK ? await scenario.script(mcp, loc, scenario.title) : await runAgent(mcp, tools, scenario.task(scenario.title));
    return { scenario, telemetry, docResults: [{ documentId: scenario.id, checks: await scenario.check(scenario.title) }], produced: [], producedEnough: true };
  }
  // Why: The snapshot must come after setup, or the parent page setup creates is counted as the model's work.
  const afterSetup = await pageIdSet(mcp);

  const telemetry = MOCK
    ? await scenario.script(mcp, loc, scenario.title)
    : await runAgent(mcp, tools, scenario.task(scenario.title));

  const after = await pageIdSet(mcp);
  const produced = [...after].filter((id) => !afterSetup.has(id));

  const docResults = [];
  const parents = new Map();
  for (const id of produced) {
    const info = await inspectDoc(mcp, id, loc.enabled);
    const checks = await universalInvariants(mcp, info, parents);

    if (scenario.expect?.parentName) {
      const p = info.parentId ? await inspectDoc(mcp, info.parentId, [loc.def]) : { variants: {} };
      const pName = Object.values(p.variants)[0]?.name ?? "";
      checks.push({
        label: `under '${scenario.expect.parentName}'`,
        pass: pName.trim().toLowerCase() === scenario.expect.parentName.toLowerCase(),
        detail: pName || "(no parent)",
      });
    }
    if (scenario.expect?.locale) {
      const v = info.variants[scenario.expect.locale];
      checks.push({
        label: `published on the '${scenario.expect.locale}' branch`,
        pass: Boolean(v && v.status === "published"),
        detail: v ? v.status : "no variant in that locale",
      });
    }
    docResults.push({ documentId: id, checks });
  }

  const producedEnough = produced.length >= (scenario.expect?.minDocs ?? 1);
  return { scenario, telemetry, docResults, produced, producedEnough };
}

function printScenario(result, dryRun) {
  const { scenario, telemetry, docResults, produced, producedEnough } = result;
  const line = "─".repeat(70);
  console.log(`\n${line}`);
  console.log(`  SCENARIO: ${scenario.id}`);
  console.log(line);

  if (!dryRun) {
    console.log(`  driver: stop_reason=${telemetry.stopReason}, tool calls=${telemetry.iterations}`);
    console.log(`  produced ${produced.length} document(s)${producedEnough ? "" : "  ✗ EXPECTED ≥ " + (scenario.expect?.minDocs ?? 1)}`);
    if (telemetry.toolErrors.length) {
      console.log("  tool errors hit (the steering signal):");
      for (const e of telemetry.toolErrors) {
        console.log(`    [${e.name}] ${JSON.stringify(e.args)?.slice(0, 200)}`);
        console.log(`        ${e.text.replace(/\n/g, "\n        ").slice(0, 600)}`);
      }
    }
  }

  let pass = producedEnough;
  for (const d of docResults) {
    console.log(`\n  doc ${d.documentId}:`);
    for (const c of d.checks) {
      if (!c.pass) pass = false;
      console.log(`    ${c.pass ? "PASS" : "FAIL"}  ${c.label}${c.detail ? `  (${c.detail})` : ""}`);
    }
  }
  if (docResults.length === 0) console.log("  (no documents produced to check)");
  console.log(`\n  → scenario ${pass ? "PASS" : "FAIL"}`);
  return pass;
}

let harness;

async function main() {
  const stamp = new Date().toISOString().slice(0, 19);
  const env = { DATABASE_URL, MCP_EMAIL, MCP_PASSWORD, MCP_HTTP_PORT: "", MCP_TOKEN: "" };
  const mcp = new McpClient({ ...env, PAPERBOY_TOOLSETS: "" });
  harness = new McpClient({ ...env, PAPERBOY_TOOLSETS: "all" });
  const stop = () => {
    mcp.kill();
    harness.kill();
  };

  try {
    await mcp.initialize();
    await harness.initialize();
    const tools = (await mcp.listTools()).map(toAnthropicTool);
    const loc = await localeInfo(mcp);
    let all = scenarios(stamp);
    if (ONLY) all = all.filter((s) => s.id === ONLY);
    if (!all.length) {
      console.error(`[eval] no scenario matches --only=${ONLY}`);
      stop();
      process.exit(2);
    }

    if (DRY_RUN) {
      console.log(`[eval] DRY RUN — ${tools.length} tools, locales=${loc.enabled.join(",")} (default ${loc.def}).`);
      console.log(`[eval] scenarios: ${all.map((s) => s.id).join(", ")}`);
      for (const s of all) {
        const ctx = (await s.setup(mcp, loc)) ?? {};
        console.log(`  setup[${s.id}] -> ${JSON.stringify(ctx)}`);
      }
      stop();
      process.exit(0);
    }

    console.log(
      MOCK
        ? `[eval] MOCK mode (deterministic scripted driver — no model)  locales=${loc.enabled.join(",")} (default ${loc.def})`
        : `[eval] model=${EVAL_MODEL}  locales=${loc.enabled.join(",")} (default ${loc.def})`,
    );
    const results = [];
    for (const s of all) {
      console.log(`\n[eval] running scenario: ${s.id}`);
      if (!s.toolsets) {
        results.push(await runScenario(mcp, tools, s, loc));
        continue;
      }
      const extra = new McpClient({ ...env, PAPERBOY_TOOLSETS: s.toolsets });
      try {
        await extra.initialize();
        results.push(await runScenario(extra, (await extra.listTools()).map(toAnthropicTool), s, loc));
      } finally {
        extra.kill();
      }
    }

    let allPass = true;
    for (const r of results) if (!printScenario(r, false)) allPass = false;

    const line = "═".repeat(70);
    console.log(`\n${line}`);
    console.log(`  OVERALL: ${allPass ? "PASS" : "FAIL"} — ${results.length} scenario(s)`);
    console.log(line + "\n");
    stop();
    process.exit(allPass ? 0 : 1);
  } catch (err) {
    console.error("\n[eval] FATAL:", err instanceof Error ? err.stack : String(err));
    if (mcp.stderr) console.error("[eval] MCP stderr tail:\n" + mcp.stderr.slice(-2000));
    stop();
    process.exit(2);
  }
}

void main();
