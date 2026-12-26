import { describe, expect, it } from "vitest";
import { BUILTIN_TYPE_TEMPLATES, ContentTypeDef, generalBlockTypes, isFormFieldType, partTypeNames } from "@paperboy/shared";

describe("nestedOnly", () => {
  it("defaults to false, so every existing stored definition is unaffected", () => {
    const parsed = ContentTypeDef.parse({
      name: "HeroBlock",
      displayName: "Hero block",
      kind: "block",
      fields: [{ name: "title", displayName: "Title", type: "text" }],
    });
    expect(parsed.nestedOnly).toBe(false);
  });

  it("round-trips when set", () => {
    const parsed = ContentTypeDef.parse({
      name: "FormDateField",
      displayName: "Date field",
      kind: "block",
      nestedOnly: true,
      fields: [{ name: "name", displayName: "Field key", type: "text" }],
    });
    expect(parsed.nestedOnly).toBe(true);
  });
});

describe("generalBlockTypes", () => {
  const t = (name: string, kind: string, nestedOnly = false) => ({ name, kind, nestedOnly });

  it("is what an area with no allow-list may offer", () => {
    const types = [
      t("HeroBlock", "block"),
      t("FormDateField", "block", true),
      t("ArticlePage", "page"),
      t("SiteSettings", "global"),
    ];
    expect(generalBlockTypes(types).map((x) => x.name)).toEqual(["HeroBlock"]);
  });

  it("treats a definition with no flag as a general block", () => {
    expect(generalBlockTypes([{ name: "OldBlock", kind: "block" }]).map((x) => x.name)).toEqual(["OldBlock"]);
  });
});

describe("partTypeNames", () => {
  it("names exactly the nestedOnly types; a definition with no flag is not a part", () => {
    const types = [{ name: "HeroBlock" }, { name: "FormDateField", nestedOnly: true }, { name: "Faq", nestedOnly: false }];
    expect([...partTypeNames(types)]).toEqual(["FormDateField"]);
  });
});

describe("the built-in form field blocks are parts", () => {
  const fieldTemplates = BUILTIN_TYPE_TEMPLATES.filter((t) => isFormFieldType(t.name));

  it("covers all ten field types", () => {
    expect(fieldTemplates).toHaveLength(10);
  });

  it("marks every one nestedOnly", () => {
    for (const t of fieldTemplates) {
      expect(t.nestedOnly, `${t.name} must be a part`).toBe(true);
    }
  });

  it("leaves the Form itself a normal block — it IS page composition", () => {
    const form = BUILTIN_TYPE_TEMPLATES.find((t) => t.name === "Form");
    expect(form?.nestedOnly ?? false).toBe(false);
  });

  it("keeps every other built-in block generally available", () => {
    const parts = BUILTIN_TYPE_TEMPLATES.filter((t) => t.nestedOnly).map((t) => t.name);
    expect(parts.sort()).toEqual([...fieldTemplates.map((t) => t.name), ...COMPOSITION_PARTS].sort());
  });

  it("is still reachable: the Form's fields area names each part explicitly", () => {
    const form = BUILTIN_TYPE_TEMPLATES.find((t) => t.name === "Form");
    const area = form?.fields.find((f) => f.name === "fields");
    expect(area?.type).toBe("contentArea");
    expect([...(area?.allowedBlocks ?? [])].sort()).toEqual(fieldTemplates.map((t) => t.name).sort());
  });
});

const COMPOSITION_PARTS = ["AccordionItemBlock", "QuestionBlock", "LinkItemBlock"];

describe("the built-in composition parts", () => {
  it.each(COMPOSITION_PARTS)("%s is a part", (name) => {
    expect(BUILTIN_TYPE_TEMPLATES.find((t) => t.name === name)?.nestedOnly).toBe(true);
  });

  it("is still reachable: some container names each one in allowedBlocks", () => {
    for (const part of COMPOSITION_PARTS) {
      const containers = BUILTIN_TYPE_TEMPLATES.filter((t) =>
        t.fields.some((f) => f.type === "contentArea" && (f.allowedBlocks ?? []).includes(part)),
      );
      expect(containers.map((c) => c.name), `${part} must be allowed somewhere`).not.toHaveLength(0);
    }
  });

  it("leaves their containers generally available", () => {
    for (const container of ["AccordionBlock", "FaqTopicBlock", "LinkListBlock"]) {
      const t = BUILTIN_TYPE_TEMPLATES.find((x) => x.name === container);
      if (!t) continue;
      expect(t.nestedOnly ?? false, `${container} must stay a normal block`).toBe(false);
    }
  });
});

describe("field names: no Object.prototype members", () => {
  const def = (name: string) => ({ name: "T", displayName: "T", kind: "block", fields: [{ name, displayName: name, type: "text" }] });
  it("refuses constructor/toString/hasOwnProperty with a self-teaching message", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty"]) {
      const r = ContentTypeDef.safeParse(def(name));
      expect(r.success, name).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toContain("built-in object property");
    }
  });
  it("still accepts ordinary names, including ones that merely start like a member", () => {
    const ok = ContentTypeDef.safeParse(def("constructorName"));
    expect(ok.success, JSON.stringify(ok.error?.issues)).toBe(true);
    expect(ContentTypeDef.safeParse(def("title")).success).toBe(true);
  });
});
