import { createDb, createContent, getAccessContext, resolveRequestedLocale, updateContent } from "@paperboy/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Suite, TEST_DB, authHeaders, login, setupApi } from "./helpers.js";

describe("resolveRequestedLocale honours the document's own site default", () => {
  let s: Suite;
  let admin: Awaited<ReturnType<typeof login>>;
  let nbSiteId: string;
  const raw = createDb(TEST_DB);

  beforeAll(async () => {
    s = await setupApi();
    admin = await login(s.app, "admin@paperboy.test", "Admin!Passw0rd");
    const created = await s.app.inject({
      method: "POST",
      url: "/api/v1/manage/sites",
      headers: authHeaders(admin),
      payload: { slug: "brand-nb-locale", name: "Brand NB Locale", defaultLocale: "nb" },
    });
    expect(created.statusCode, created.body).toBe(200);
    nbSiteId = created.json().id as string;
  });
  afterAll(async () => {
    await s.app.close();
    await raw.sql.end();
  });

  async function nbCtx() {
    const users = (await raw.sql`SELECT id FROM users WHERE email = 'admin@paperboy.test'`) as unknown as {
      id: string;
    }[];
    return { ...(await getAccessContext(raw.db, users[0].id, nbSiteId)), via: "mcp" as const };
  }

  // Why: With a single variant the sole-locale fallback hides the bug, so the page needs both nb and en.
  async function bilingualPage(name: string): Promise<string> {
    const ctx = await nbCtx();
    const page = await createContent(raw.db, ctx, { type: "ArticlePage", parentId: null, locale: "nb", name });
    await updateContent(raw.db, ctx, page.documentId, "en", { data: { heading: `${name} (en)` } });
    const codes = (await raw.sql`
      SELECT DISTINCT locale FROM content_version WHERE document_id = ${page.documentId} ORDER BY locale
    `) as unknown as { locale: string }[];
    expect(codes.map((c) => c.locale), "fixture must be bilingual to discriminate").toEqual(["en", "nb"]);
    return page.documentId;
  }

  it("a bilingual doc on an nb site resolves to nb, not the global default en", async () => {
    const documentId = await bilingualPage("Tospraklig artikkel");
    expect(await resolveRequestedLocale(raw.db, documentId)).toBe("nb");
  });

  it("a locale-less write on that doc edits the nb branch, not en", async () => {
    const ctx = await nbCtx();
    const documentId = await bilingualPage("Skriv uten locale");

    const loc = await resolveRequestedLocale(raw.db, documentId);
    await updateContent(raw.db, ctx, documentId, loc, { data: { heading: "Endret uten locale" } });

    const rows = (await raw.sql`
      SELECT locale, data->>'heading' AS heading
      FROM content_version WHERE document_id = ${documentId} AND status = 'draft' ORDER BY locale
    `) as unknown as { locale: string; heading: string | null }[];
    const nb = rows.find((r) => r.locale === "nb");
    const en = rows.find((r) => r.locale === "en");
    expect(nb?.heading, "the nb branch should have received the edit").toBe("Endret uten locale");
    expect(en?.heading, "the en branch must be untouched").not.toBe("Endret uten locale");
  });

  it("an explicit locale still wins over the site default", async () => {
    const ctx = await nbCtx();
    const page = await createContent(raw.db, ctx, {
      type: "ArticlePage",
      parentId: null,
      locale: "nb",
      name: "Eksplisitt",
    });
    expect(await resolveRequestedLocale(raw.db, page.documentId, "en")).toBe("en");
  });

  it("the Default site still resolves to en (no regression for single-site installs)", async () => {
    expect(await resolveRequestedLocale(raw.db, s.ids.homeId)).toBe("en");
  });
});
