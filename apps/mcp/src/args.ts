import { z } from "zod";

export const loc = z.string().optional().describe("Locale code. Omit for the document's own locale (its site-default variant, else its only variant).");
export const docId = z.string().describe("The item's documentId (stable across locales and versions), e.g. from list_tree, list_content or get_content.");
/** Strict ISO instant — a bare local time has no timezone and would publish at a server-dependent moment (rule 1: reject, don't guess). */
export const isoInstant = (field: string) =>
  z.iso.datetime({
    offset: true,
    error: `${field} must be a full ISO 8601 datetime with timezone, e.g. "2026-09-01T09:00:00Z" — a bare "2026-09-01T09:00" has no timezone and is ambiguous`,
  });
