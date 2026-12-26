import { describe, expect, it } from "vitest";
const FORM_SERVER_ONLY_FIELDS = new Set(["notifyWebhooks", "retentionDays", "captureMetadata", "notifyEmail", "notifyByEmail"]);

import {
  BUILTIN_TYPE_TEMPLATES,
  BUILTIN_TYPE_TEMPLATE_NAMES,
  ContentTypeDef,
  SEO_FIELD_NAMES,
} from "@paperboy/shared";

describe("Built-in type-template library", () => {
  it("ships the essential editorial set", () => {
    const names = BUILTIN_TYPE_TEMPLATES.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "AccordionBlock", "AccordionItemBlock", "ArticleListPage", "ArticlePage", "BannerBlock",
        "FaqBlock", "FaqPage", "FaqTopicBlock", "FooterSettings", "HeaderSettings", "HeroBlock", "ImageBlock",
        "LinkItemBlock", "LinkListBlock", "PersonBlock", "PersonPage",
        "QuestionBlock", "QuoteBlock", "SectionPage", "StartPage", "TeaserListBlock", "TextBlock",
        "VideoBlock",
        "Form", "FormCheckboxField", "FormConsentField", "FormDateField", "FormEmailField",
        "FormNumberField", "FormRadioField", "FormSelectField", "FormStaticText",
        "FormTextField", "FormTextareaField",
      ].sort(),
    );
  });

  it("every template is a valid ContentTypeDef with unique names", () => {
    for (const t of BUILTIN_TYPE_TEMPLATES) expect(() => ContentTypeDef.parse(t)).not.toThrow();
    expect(new Set(BUILTIN_TYPE_TEMPLATES.map((t) => t.name)).size).toBe(BUILTIN_TYPE_TEMPLATES.length);
    expect(BUILTIN_TYPE_TEMPLATE_NAMES.has("ArticlePage")).toBe(true);
  });

  it("every contentArea allowedBlocks entry resolves to a built-in BLOCK template", () => {
    const byName = new Map(BUILTIN_TYPE_TEMPLATES.map((t) => [t.name, t]));
    for (const t of BUILTIN_TYPE_TEMPLATES) {
      for (const f of t.fields.filter((f) => f.type === "contentArea")) {
        for (const b of f.allowedBlocks) {
          const target = byName.get(b);
          expect(target, `${t.name}.${f.name} references '${b}'`).toBeDefined();
          expect(target!.kind, `${t.name}.${f.name} references non-block '${b}'`).toBe("block");
        }
      }
    }
  });

  it("carries the editorial quality bar: descriptions, help texts, public delivery", () => {
    for (const t of BUILTIN_TYPE_TEMPLATES) {
      expect(t.description, `${t.name} needs a description`).not.toBe("");
      expect(t.icon.startsWith("ph:"), `${t.name} icon should be a phosphor name`).toBe(true);
      for (const f of t.fields) {
        expect(f.helpText, `${t.name}.${f.name} needs helpText`).toBeTruthy();
        const serverOnly = t.name === "Form" && FORM_SERVER_ONLY_FIELDS.has(f.name);
        expect(f.delivery, `${t.name}.${f.name} should be ${serverOnly ? "private" : "public"}`).toBe(
          serverOnly ? "private" : "public",
        );
      }
    }
  });

  it("pages carry the SEO contract: schemaType + a seoRole:title field, and never reserved SEO names", () => {
    for (const t of BUILTIN_TYPE_TEMPLATES.filter((t) => t.kind === "page")) {
      expect(t.schemaType, `${t.name} needs a schemaType`).toBeTruthy();
      for (const f of t.fields) {
        expect(SEO_FIELD_NAMES.has(f.name), `${t.name}.${f.name} collides with the reserved SEO group`).toBe(false);
      }
    }
    for (const t of BUILTIN_TYPE_TEMPLATES.filter((t) => t.kind === "page" && t.name !== "PersonPage")) {
      expect(t.fields.some((f) => f.seoRole === "title"), `${t.name} needs a seoRole:title field`).toBe(true);
    }
  });

  it("the Form's settings are grouped into editor tabs — and every field deliberately", () => {
    const form = BUILTIN_TYPE_TEMPLATES.find((t) => t.name === "Form")!;
    const byGroup = (g: string) => form.fields.filter((f) => (f.group ?? "Content") === g).map((f) => f.name).sort();
    expect(byGroup("Content")).toEqual(["fields", "intro", "submitLabel", "title"]);
    expect(byGroup("After submitting")).toEqual(["confirmation", "confirmationText", "redirectTo"]);
    expect(byGroup("Protection & privacy")).toEqual(
      ["captureMetadata", "notifyByEmail", "notifyEmail", "notifyWebhooks", "retentionDays", "spamProtection"],
    );
    expect(form.fields).toHaveLength(13);
  });

  it("the teaser/promote pattern is consistent across listed page types", () => {
    const teaserPages = BUILTIN_TYPE_TEMPLATES.filter((t) => t.fields.some((f) => f.group === "Teaser"));
    expect(teaserPages.map((t) => t.name).sort()).toEqual(["ArticleListPage", "ArticlePage", "FaqPage", "SectionPage"]);
    for (const t of teaserPages) {
      const teaser = t.fields.filter((f) => f.group === "Teaser").map((f) => f.name).sort();
      expect(teaser, `${t.name} teaser group`).toEqual(["teaserImage", "teaserText", "teaserTitle"]);
    }
  });
});
