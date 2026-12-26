import { resolveAiRuntimeConfig } from "@paperboy/db";
import { AI_TASKS, aiAssist } from "@paperboy/shared";
import { z } from "zod";
import { AI_ENV } from "../config.js";
import { db } from "../session.js";
import { tool } from "../registry.js";

export function registerAssistTools(): void {
  /* ---------------------------------- AI --------------------------------- */
  tool("assist_writing", "content.update", "Run the CMS's writing assistant on a piece of text: SEO titles and descriptions, summaries, polishing, rewrites, variants, translation, drafting from a brief, schema.org field suggestions. Returns {result, provider}: result is the text (for variants, a JSON array of 3 strings). It saves nothing — write the result with set_field or update_content. It uses the model set in Settings → AI provider; without one, only meta_title, meta_description and summarize work (by truncation) and the rest are refused with a hint. It cannot write image alt text, since it never sees the image: write that yourself and save it with update_asset_alt.",
    {
      task: z.enum(AI_TASKS).describe("meta_title / meta_description = SEO text from the input; summarize; improve = polish grammar and flow; rewrite; variants = 3 alternatives as a JSON array; translate (needs targetLocale); write = 2-4 paragraphs about the topic in input; schema_fields = suggested fields for the schema.org @type named in input; alt_text is refused (see above)."),
      input: z.string().min(1).describe("The text to work on (or, for write, the topic/brief)."),
      targetLocale: z.string().optional().describe("Locale code of the output language, e.g. 'nb'. Required for translate; for improve/rewrite/variants it overrides 'same language as the input'."),
    },
    async (a) => { return aiAssist(a, await resolveAiRuntimeConfig(db, AI_ENV)); });
}
