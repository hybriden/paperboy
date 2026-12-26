import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Suite, authHeaders, login, setupApi } from "./helpers.js";

describe("AI content agent: tool arguments that are JSON but not an object", () => {
  let s: Suite;
  let editor: Awaited<ReturnType<typeof login>>;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    s = await setupApi();
    editor = await login(s.app, "editor@paperboy.test", "Editor!Passw0rd");
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  afterAll(async () => {
    await s.app.close();
  });

  it.each(["null", "[]", '"text"'])("answers %s with a tool error and finishes the run", async (argumentsJson) => {
    s.app.aiEnv.AI_PROVIDER = "openai";
    s.app.aiEnv.OPENAI_API_KEY = "sk-oai-agent";
    s.app.aiEnv.OPENAI_BASE_URL = "https://llm.agent-test/v1";
    const turns = [
      { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "create_content", arguments: argumentsJson } }] } }] },
      { choices: [{ message: { content: "Stopped after the error." } }] },
    ];
    let call = 0;
    globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
      if (!(url instanceof Request ? url.url : String(url)).includes("llm.agent-test")) return realFetch(url, init);
      return Response.json(turns[Math.min(call++, turns.length - 1)]);
    });

    const res = await s.app.inject({ method: "POST", url: "/api/v1/ai/agent", headers: authHeaders(editor), payload: { brief: "Create one article page.", locale: "en" } });

    expect(res.payload).toContain("not valid JSON");
    expect(res.payload).toContain('"type":"done"');
    expect(call).toBe(2);
  });
});
