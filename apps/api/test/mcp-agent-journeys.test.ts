import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_KEY, TEST_DB, type Suite, authHeaders, login, setupApi } from "./helpers.js";
import { McpClient } from "./mcp-stdio-client.js";

// Why: The text must be English, because the language guard refuses a Norwegian body in the en branch.
const LONG_BODY = [
  "# Hardware news: GPU prices are climbing again\n",
  "Graphics card prices are up **23%** since New Year — driven by the DRAM shortage and surging demand for AI accelerators.\n",
  "## What is happening in the market?\n",
  "- HBM capacity is sold out through 2027\n- Hyperscalers are vacuuming up the market for `H200` cards\n- Consumer cards are deprioritised in production\n",
  "## Technical background\n",
  "```python\n# Eksempel: måling av tokens/sekund (æøå survives code fences)\nimport time\nstart = time.time()\ntokens = run_inference(model, prompt)\nprint(f\"{len(tokens) / (time.time() - start):.1f} tok/s\")\n```\n",
  "> «We are seeing structural under-capacity in the memory market», says analyst Kari Nordmann of Tek-analyse AS.\n",
  "## What does it mean for you?\n",
  "1. Hold off upgrading if you can — prices likely normalise in Q3\n2. Used previous-generation cards are now a real alternative\n3. Cloud compute gets relatively cheaper as owning hardware gets expensive\n",
  "Remember: special characters like æ, ø and å must survive end to end — as must «smart quotes», em-dashes — and emoji 🚀 too.\n",
].join("\n").repeat(2);

describe("MCP agent journeys (real production sequences)", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  let mcp: McpClient;

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    const users = (await s.app.inject({ method: "GET", url: "/api/v1/manage/users", headers: { cookie: admin.cookie } })).json<Array<{ id: string; email: string }>>();
    const adminId = users.find((u) => u.email === "admin@paperboy.test")!.id;
    const minted = await s.app.inject({ method: "POST", url: "/api/v1/manage/mcp-tokens", headers: authHeaders(admin), payload: { name: "journey-suite", userId: adminId } });
    const token = minted.json().token as string;
    mcp = new McpClient({ DATABASE_URL: TEST_DB, MCP_TOKEN: token, MCP_HTTP_PORT: "" });
    await mcp.initialize();
  }, 90_000);

  afterAll(async () => {
    mcp?.kill();
    await s.app.close();
  });

  async function deliveryBySlug(slug: string, locale: string) {
    return s.app.inject({
      method: "GET",
      url: `/api/v1/delivery/content/by-slug?slug=${encodeURIComponent(slug)}&locale=${locale}`,
      headers: { "x-api-key": PUBLIC_KEY },
    });
  }

  describe("J1: scheduled drafter publish loop", () => {
    let docId: string;

    it("delivery_list returns the published blog posts (the 'fetch published posts' node)", async () => {
      const r = await mcp.call("delivery_list", { parentId: s.ids.blogId, type: "BlogPost" });
      expect(r.isError).toBe(false);
      const items = (r.json as { items: Array<{ documentId: string }> }).items;
      expect(items.length).toBeGreaterThanOrEqual(1);
    });

    it("create_content under the blog parent auto-slugs and lands in the tree", async () => {
      const r = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "GPU prices climb again — what it means",
        parentId: s.ids.blogId,
      });
      expect(r.isError).toBe(false);
      const created = r.json as { documentId: string; slug: string; parentId: string };
      docId = created.documentId;
      expect(created.parentId).toBe(s.ids.blogId);
      expect(created.slug).toBe("gpu-prices-climb-again-what-it-means");
    });

    it("set_field fills every field the drafters write — including the long markdown body", async () => {
      const fields: Array<[string, string]> = [
        ["title", "GPU prices climb again — what it means"],
        ["summary", "DRAM shortage pushes GPU prices up 23% — here is what to do about it."],
        ["body", LONG_BODY],
        ["metaDescription", "GPU price analysis: DRAM shortage, HBM allocation and what buyers should do."],
        ["ogType", "article"],
        ["publishDate", "2026-06-07T08:00:00.000Z"],
      ];
      for (const [field, value] of fields) {
        const r = await mcp.call("set_field", { documentId: docId, locale: "en", field, value });
        expect(r.isError, `set_field ${field}: ${r.text.slice(0, 200)}`).toBe(false);
      }
    });

    it("publish succeeds and the delivery output is byte-identical (no flattening, no mangling)", async () => {
      const pub = await mcp.call("publish_content", { documentId: docId, locale: "en" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);

      const res = await deliveryBySlug("gpu-prices-climb-again-what-it-means", "en");
      expect(res.statusCode).toBe(200);
      const body = res.json<{ name: string; data: Record<string, unknown> }>();
      expect(body.name).toBe("GPU prices climb again — what it means");
      expect(body.data.body).toBe(LONG_BODY);
      expect(body.data.ogType).toBe("article");
    });

    it("the new post appears in the next delivery_list poll (what tomorrow's run sees)", async () => {
      const r = await mcp.call("delivery_list", { parentId: s.ids.blogId, type: "BlogPost" });
      const items = (r.json as { items: Array<{ documentId: string }> }).items;
      expect(items.map((i) => i.documentId)).toContain(docId);
    });
  });

  describe("J2: create in en, write nb, publish nb (the 2026-06-06 incident)", () => {
    let docId: string;

    it("replays the exact sequence: orientation reads → create(en) → set_field×N(nb) → publish(nb)", async () => {
      expect((await mcp.call("list_content_types")).isError).toBe(false);
      expect((await mcp.call("list_tree", {})).isError).toBe(false);
      expect((await mcp.call("list_sites")).isError).toBe(false);

      const created = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "Japansk interiør: en historie",
        parentId: s.ids.blogId,
      });
      expect(created.isError).toBe(false);
      docId = (created.json as { documentId: string }).documentId;

      for (const [field, value] of [
        ["title", "Japansk interiør: en historie"],
        ["summary", "Fra tatamistuer og wabi-sabi til dagens Japandi-trend."],
        ["body", "# Japansk interiør\n\nWabi-sabi, zen og Japandi — hele historien."],
      ] as const) {
        const r = await mcp.call("set_field", { documentId: docId, locale: "nb", field, value });
        expect(r.isError, r.text.slice(0, 200)).toBe(false);
      }

      const pub = await mcp.call("publish_content", { documentId: docId, locale: "nb" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);
      const published = pub.json as { name: string; slug: string };
      expect(published.name).toBe("Japansk interiør: en historie");
      expect(published.slug).toBe("japansk-interior-en-historie");
    });

    it("the nb post is live at the inherited slug through delivery", async () => {
      const res = await deliveryBySlug("japansk-interior-en-historie", "nb");
      expect(res.statusCode).toBe(200);
      expect(res.json<{ locale: string }>().locale).toBe("nb");
    });

    it("J3: set_field en translations on the same doc, publish en — locales stay independent", async () => {
      for (const [field, value] of [
        ["title", "Japanese Interior: A History"],
        ["summary", "From tatami rooms and wabi-sabi to today's Japandi trend."],
        ["body", "# Japanese Interior\n\nWabi-sabi, zen and Japandi — the whole story."],
      ] as const) {
        const r = await mcp.call("set_field", { documentId: docId, locale: "en", field, value });
        expect(r.isError, r.text.slice(0, 200)).toBe(false);
      }
      const pub = await mcp.call("publish_content", { documentId: docId, locale: "en" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);

      const en = await deliveryBySlug("japansk-interior-en-historie", "en");
      expect(en.statusCode).toBe(200);
      expect(en.json<{ data: { title: string } }>().data.title).toBe("Japanese Interior: A History");
      const nb = await deliveryBySlug("japansk-interior-en-historie", "nb");
      expect(nb.json<{ data: { title: string } }>().data.title).toBe("Japansk interiør: en historie");
    });
  });

  describe("J4: long strings mangled to {} in `data` — the stuck-loop class", () => {
    let docId: string;

    beforeAll(async () => {
      const created = await mcp.call("create_content", { type: "BlogPost", locale: "en", name: "Mangled args victim", parentId: s.ids.blogId });
      docId = (created.json as { documentId: string }).documentId;
    });

    it("rejects the mangled write with an error that steers to set_field (rule 4)", async () => {
      const r = await mcp.call("update_content", {
        documentId: docId,
        locale: "en",
        data: { body: {}, metaDescription: {}, summary: {} },
        merge: false,
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("'summary' is a text field");
      expect(r.text).toContain("'body' is a markdown field");
      expect(r.text).toContain("set_field");
    });

    it("the steered follow-up (set_field) then succeeds in one step", async () => {
      const r = await mcp.call("set_field", { documentId: docId, locale: "en", field: "body", value: LONG_BODY });
      expect(r.isError, r.text.slice(0, 200)).toBe(false);
      expect((r.json as { data: { body: string } }).data.body).toBe(LONG_BODY);
    });
  });

  describe("J5: meaning-preserving text wrappers coerce instead of erroring", () => {
    let docId: string;

    beforeAll(async () => {
      const created = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "Wrapper dance page" });
      docId = (created.json as { documentId: string }).documentId;
    });

    const WRAPPERS: Array<[string, Record<string, unknown>]> = [
      ["{type:'text', text}", { type: "text", text: "Open-source tools and after-hours AI experiments." }],
      ["{text}", { text: "Open-source tools and after-hours AI experiments." }],
      ["{raw}", { raw: "Open-source tools and after-hours AI experiments." }],
    ];

    for (const [label, wrapper] of WRAPPERS) {
      it(`text field given ${label} → unwrapped to the inner string (rule 3)`, async () => {
        const r = await mcp.call("update_content", {
          documentId: docId,
          locale: "en",
          data: { heading: wrapper },
          merge: true,
        });
        expect(r.isError, r.text.slice(0, 300)).toBe(false);
        expect((r.json as { data: { heading: string } }).data.heading).toBe(
          "Open-source tools and after-hours AI experiments.",
        );
      });
    }

    it("genuinely ambiguous objects still error helpfully (no garbage-in-success-out)", async () => {
      const r = await mcp.call("update_content", {
        documentId: docId,
        locale: "en",
        data: { heading: { foo: 1, bar: 2 } },
        merge: true,
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("'heading' is a text field");
    });
  });

  describe("J6: unknown content-type name errors list the real names", () => {
    it("list_content_types {name: 'blog-post'} names the available types for one-step correction", async () => {
      const r = await mcp.call("list_content_types", { name: "blog-post" });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("BlogPost");
      expect(r.text).toContain("ArticlePage");
    });
  });

  describe("J8: set_field without locale on a single-locale document targets THAT locale", () => {
    it("never silently forks a phantom variant in the static default locale", async () => {
      const created = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "nb",
        name: "Norsk-eneste dokument",
        parentId: s.ids.blogId,
      });
      expect(created.isError).toBe(false);
      const docId = (created.json as { documentId: string }).documentId;

      const r = await mcp.call("set_field", { documentId: docId, field: "author", value: "Interiør, Japan" });
      expect(r.isError, r.text.slice(0, 300)).toBe(false);

      const nb = await mcp.call("get_content", { documentId: docId, locale: "nb" });
      expect((nb.json as { data: { author?: string } }).data.author).toBe("Interiør, Japan");

      const en = await mcp.call("get_content", { documentId: docId, locale: "en" });
      const enBody = en.json as { versionNumber: number; data: Record<string, unknown> };
      expect(enBody.versionNumber).toBe(0);
      expect(enBody.data).toEqual({});
    });
  });

  describe("J9: language/branch mismatch guard at agent publish", () => {
    let docId: string;
    const NORSK_BODY = [
      "# Japansk interiør – En reise gjennom tid og estetikk\n",
      "Japansk interiørdesign har fascinert verden i generasjoner. Med sin dypt rotfestede",
      "filosofi om enkelhet, naturlighet og harmoni representerer japansk design noe unikt –",
      "ikke bare estetiske valg, men en hel livsfilosofi manifestert i rom og gjenstander.\n",
      "## Røttene\n",
      "For å forstå japansk interiør må vi først forstå wabi-sabi – en japansk verdensoppfatning",
      "som anerkjenner skjønnhet i det ufullkomne, det midlertidige og det enkle. Den oppstod",
      "fra zen-buddhismen og lærte at skjønnhet finnes i naturmaterialenes råhet, i en skjevt",
      "brent keramikkbolle og i patinaen som tiden legger på alt vi omgir oss med hjemme.\n",
    ].join("\n");

    it("publishing clearly-Norwegian content into the 'en' branch is refused self-teachingly", async () => {
      const created = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "Japansk interiør – tidsreisen",
        parentId: s.ids.blogId,
      });
      docId = (created.json as { documentId: string }).documentId;
      for (const [field, value] of [
        ["title", "Japansk interiør – tidsreisen"],
        ["body", NORSK_BODY],
      ] as const) {
        const r = await mcp.call("set_field", { documentId: docId, locale: "en", field, value, allowLanguageMismatch: true });
        expect(r.isError).toBe(false);
      }

      const pub = await mcp.call("publish_content", { documentId: docId, locale: "en" });
      expect(pub.isError).toBe(true);
      expect(pub.text).toContain("nb");
      expect(pub.text).toContain("copy_variant");
      expect(pub.text).toContain("allowLanguageMismatch");
    });

    it("the explicit override publishes when the mismatch is intended", async () => {
      const pub = await mcp.call("publish_content", { documentId: docId, locale: "en", allowLanguageMismatch: true });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);
    });

    it("the recovery is ONE atomic call: copy_variant moves the whole draft to the right branch", async () => {
      const created = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "Atomisk flytting",
        parentId: s.ids.blogId,
      });
      const id = (created.json as { documentId: string }).documentId;
      await mcp.call("set_field", { documentId: id, locale: "en", field: "title", value: "Atomisk flytting", allowLanguageMismatch: true });
      await mcp.call("set_field", { documentId: id, locale: "en", field: "body", value: NORSK_BODY, allowLanguageMismatch: true });
      await mcp.call("set_field", { documentId: id, locale: "en", field: "author", value: "Interiør, Japan", allowLanguageMismatch: true });

      const refused = await mcp.call("publish_content", { documentId: id, locale: "en" });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("copy_variant");

      const moved = await mcp.call("copy_variant", { documentId: id, fromLocale: "en", toLocale: "nb" });
      expect(moved.isError, moved.text.slice(0, 300)).toBe(false);
      const nb = moved.json as { name: string; data: Record<string, unknown> };
      expect(nb.name).toBe("Atomisk flytting");
      expect(nb.data.body).toBe(NORSK_BODY);
      expect(nb.data.title).toBe("Atomisk flytting");
      expect(nb.data.author).toBe("Interiør, Japan");

      const pub = await mcp.call("publish_content", { documentId: id, locale: "nb" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);

      const drop = await mcp.call("discard_draft", { documentId: id, locale: "en" });
      expect(drop.isError).toBe(false);
      const en = await mcp.call("get_content", { documentId: id, locale: "en" });
      expect((en.json as { versionNumber: number }).versionNumber).toBe(0);
    });

    it("English content in the en branch is untouched by the guard", async () => {
      const created = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "English post stays english",
        parentId: s.ids.blogId,
      });
      const id = (created.json as { documentId: string }).documentId;
      await mcp.call("set_field", { documentId: id, locale: "en", field: "title", value: "English post stays english" });
      await mcp.call("set_field", {
        documentId: id,
        locale: "en",
        field: "body",
        value:
          "# English post\n\nThis is a perfectly ordinary English article about hardware prices and the things we have seen in the market this year. It should publish without any language guard getting in the way of the agent doing its job.",
      });
      const pub = await mcp.call("publish_content", { documentId: id, locale: "en" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);
    });
  });

  describe("J10: content type must match the parent list page's listedType", () => {
    it("creating a mismatched type under a ListPage is refused, naming the listed type", async () => {
      const r = await mcp.call("create_content", {
        type: "ArticlePage",
        locale: "en",
        name: "Wrong type under Blog",
        parentId: s.ids.blogId,
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("BlogPost");
      expect(r.text).toMatch(/list/i);
      expect(r.text).toContain("allowTypeMismatch");
    });

    it("omitting the type under a ListPage inherits its listedType", async () => {
      const r = await mcp.call("create_content", {
        locale: "en",
        name: "Type inherited from Blog",
        parentId: s.ids.blogId,
      });
      expect(r.isError, r.text.slice(0, 300)).toBe(false);
      expect((r.json as { type: string }).type).toBe("BlogPost");
    });

    it("the matching type is created normally", async () => {
      const r = await mcp.call("create_content", {
        type: "BlogPost",
        locale: "en",
        name: "Right type under Blog",
        parentId: s.ids.blogId,
      });
      expect(r.isError, r.text.slice(0, 300)).toBe(false);
      expect((r.json as { type: string }).type).toBe("BlogPost");
    });

    it("the explicit override allows a deliberate sub-page of another type", async () => {
      const r = await mcp.call("create_content", {
        type: "ArticlePage",
        locale: "en",
        name: "Deliberate sub-page",
        parentId: s.ids.blogId,
        allowTypeMismatch: true,
      });
      expect(r.isError, r.text.slice(0, 300)).toBe(false);
      expect((r.json as { type: string }).type).toBe("ArticlePage");
    });
  });

  describe("J7: premature publish self-teaches and recovers in one step", () => {
    it("publish → required-field error → one set_field → publish OK", async () => {
      const created = await mcp.call("create_content", { type: "BlogPost", locale: "en", name: "Premature publish", parentId: s.ids.blogId });
      const docId = (created.json as { documentId: string }).documentId;

      const early = await mcp.call("publish_content", { documentId: docId, locale: "en" });
      expect(early.isError).toBe(true);
      expect(early.text).toContain("title");
      expect(early.text).toContain("merge:true");

      const fix = await mcp.call("set_field", { documentId: docId, locale: "en", field: "title", value: "Premature publish" });
      expect(fix.isError).toBe(false);
      const pub = await mcp.call("publish_content", { documentId: docId, locale: "en" });
      expect(pub.isError, pub.text.slice(0, 300)).toBe(false);
    });
  });

  describe("J8: agent write-time language guard (Norwegian richtext body refused on 'en')", () => {
    const NB_BODY =
      "Skandinavisk interiørdesign er kjent for sin enkelhet og funksjonalitet. " +
      "Møblene er ofte laget av lyst tre, og fargene er dempede og naturlige. " +
      "Det handler om å skape et hjem som er både vakkert og praktisk å bo i, " +
      "der lyset og rommet får komme til sin rett gjennom hele det lange året.";

    it("refuses a Norwegian richtext body written into 'en', names the 'nb' branch, and the nb write succeeds", async () => {
      const created = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "skandinavisk interiør" });
      expect(created.isError, created.text.slice(0, 200)).toBe(false);
      const docId = (created.json as { documentId: string }).documentId;

      const wrong = await mcp.call("set_field", { documentId: docId, locale: "en", field: "intro", value: NB_BODY });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain("nb");
      expect(wrong.text).toContain("allowLanguageMismatch");

      const right = await mcp.call("set_field", { documentId: docId, locale: "nb", field: "intro", value: NB_BODY });
      expect(right.isError, right.text.slice(0, 200)).toBe(false);
    });

    it("the escape hatch lets a deliberate cross-language write through", async () => {
      const created = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "deliberate mismatch" });
      const docId = (created.json as { documentId: string }).documentId;
      const forced = await mcp.call("set_field", { documentId: docId, locale: "en", field: "intro", value: NB_BODY, allowLanguageMismatch: true });
      expect(forced.isError, forced.text.slice(0, 200)).toBe(false);
    });

    it("a one-shot create with initial data is guarded the same way, and its error names an escape hatch create_content actually has", async () => {
      const wrong = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "one-shot norsk", data: { intro: NB_BODY } });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain("allowLanguageMismatch");
      const forced = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "one-shot norsk", data: { intro: NB_BODY }, allowLanguageMismatch: true });
      expect(forced.isError, forced.text.slice(0, 200)).toBe(false);
      expect((forced.json as { documentId: string }).documentId).toBeTruthy();
    });
  });

  describe("forensic trail: richtext coercion records the raw input", () => {
    it("a markdown-string write to a richtext field leaves a content.richtext_coerced audit row", async () => {
      const created = await mcp.call("create_content", { type: "ArticlePage", locale: "en", name: "Forensic breadcrumb" });
      const docId = (created.json as { documentId: string }).documentId;
      const MD = "## A heading\n\nA paragraph **with** structure and a [link](https://example.com).";
      const w = await mcp.call("set_field", { documentId: docId, locale: "en", field: "intro", value: MD });
      expect(w.isError, w.text.slice(0, 200)).toBe(false);

      // Why: The audit action filter strips underscores as LIKE wildcards, so the action is matched here instead.
      const res = await s.app.inject({
        method: "GET",
        url: `/api/v1/manage/audit?documentId=${docId}`,
        headers: authHeaders(admin),
      });
      expect(res.statusCode).toBe(200);
      const all = res.json<Array<{ action: string; detail: { fields?: Array<{ field: string; inputKind: string; input: string }> } }>>();
      const rows = all.filter((r) => r.action === "content.richtext_coerced");
      expect(rows.length).toBeGreaterThanOrEqual(1);
      const trail = rows[0].detail.fields!.find((f) => f.field === "intro");
      expect(trail).toBeDefined();
      expect(trail!.inputKind).toBe("markdown-string");
      expect(trail!.input).toContain("## A heading");
    });
  });
});
