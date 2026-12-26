import {
  createContentType,
  createTypeTemplate,
  deleteTypeTemplate,
  exportTypeTemplates,
  getContentType,
  getTypeTemplate,
  importTypeTemplates,
  instantiateTypeTemplate,
  listContentTypes,
  listTypeTemplates,
  updateContentType,
  updateTypeTemplate,
} from "@paperboy/db";
import {
  ContentTypeDef,
  type FieldDef,
  TYPE_TEMPLATE_EXPORT_FORMAT,
  TYPE_TEMPLATE_EXPORT_VERSION,
  fieldFormatHint,
} from "@paperboy/shared";
import { z } from "zod";
import { ctx, db, mcpAudit, requireCrossSiteToken } from "../session.js";
import { tool } from "../registry.js";

// Annotate each field with the JSON shape update_content expects for it, so an
// agent learns the encoding from the type itself (not by trial and error).
/** The read-side annotations withFieldFormats adds. A definition an agent read,
 *  edited and sent back carries them; they are ours, so drop them before the
 *  strict parse instead of refusing the write over our own keys. */
function withoutFieldFormats(def: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(def.fields)) return def;
  const fields = def.fields.map((f: unknown) => {
    if (!f || typeof f !== "object") return f;
    return Object.fromEntries(Object.entries(f).filter(([key]) => key !== "valueFormat" && key !== "valueExample"));
  });
  return { ...def, fields };
}

function withFieldFormats<T extends { fields: FieldDef[] }>(def: T): T & { fields: Array<FieldDef & { valueFormat: string; valueExample: unknown }> } {
  return {
    ...def,
    fields: def.fields.map((f) => {
      const { format, example } = fieldFormatHint(f);
      return { ...f, valueFormat: format, valueExample: example };
    }),
  };
}

export function registerContentTypeTools(): void {
  /* ----------------------------- content model --------------------------- */
  tool(
    "list_content_types", "content.read",
    "Read the content model of a site: the types every site shares plus the site's own (`siteId` null = shared). Pass name to get ONE type's definition — name, kind, displayName, schemaType and fields (name, type, required, options, allowed blocks of a content area…); an unknown name is refused with the list of real names. Call this before writing content of a type. " +
      "Each field carries valueFormat + valueExample: the exact JSON shape create_content/update_content expect. These are LIVE types editors fill in; reusable type recipes (templates) live in the schema toolset. Omit name to get every full definition, which is large, so prefer name.",
    { name: z.string().optional().describe("Content type name, PascalCase, e.g. 'BlogPost' (as in a content item's `type`). Omit to list all.") },
    async ({ name }) => {
      return name === undefined ? (await listContentTypes(db, ctx().siteId)).map(withFieldFormats) : withFieldFormats(await getContentType(db, name, ctx().siteId));
    });
  tool(
    "create_content_type", "contenttype.manage",
    "Create a new content type (the schema editors fill in) from a full ContentTypeDef. Set definition.siteId to a site id (see list_sites) for a type only that site uses, or leave it out/null to share it with every site. Names are unique across every site, and designing types needs a token not limited to one site. Faster for common shapes: list_type_templates + instantiate_type_template. The definition is validated and a bad one is refused with the offending path; an existing name is refused (409) — change that type with update_content_type. Returns the stored definition.",
    { definition: z.record(z.string(), z.unknown()).describe("A ContentTypeDef: {name: 'PascalCase', kind: 'page'|'block'|'global', fields: [{name, type, …}], …}. Copy the shape of an existing one from list_content_types {name}.") },
    async ({ definition }) => { requireCrossSiteToken("Content-type design"); const def = ContentTypeDef.parse(withoutFieldFormats(definition)); const r = await createContentType(db, ctx(), def); await mcpAudit("contenttype.create", null, null, { name: def.name, kind: def.kind }); return r; });
  tool(
    "update_content_type", "contenttype.manage",
    "Replace a content type's definition (add/remove/rename fields, change options). name and kind are immutable. Send the FULL definition — read it with list_content_types {name}, edit, send back; a field you leave out is removed from the schema. Existing content is not migrated: its stored values for removed fields are simply no longer shown or delivered. siteId binds the type to one site (null = shared, omitted = unchanged); binding is refused while another site holds content of it. Needs contenttype.manage and a token for every site. Returns the new definition. To add a type instead, create_content_type.",
    { name: z.string().describe("The existing type's name, e.g. 'BlogPost'."), definition: z.record(z.string(), z.unknown()).describe("The full updated ContentTypeDef (same shape list_content_types {name} returns; its valueFormat/valueExample annotations are ignored).") },
    async ({ name, definition }) => { requireCrossSiteToken("Content-type design"); const r = await updateContentType(db, ctx(), name, ContentTypeDef.parse(withoutFieldFormats(definition))); await mcpAudit("contenttype.update", null, null, { name }); return r.next; });

  /* --------------------- content-type template collection ------------------ */
  // Named, reusable ContentTypeDef recipes: save a type as a template, then
  // instantiate it back into a real content type (optionally under a new name).
  tool(
    "list_type_templates", "content.read",
    "Read the type-template library — named ContentTypeDef RECIPES, not live types: the BUILT-IN starters that ship with Paperboy (read-only) plus stored templates. Pass name to get one template's full definition (to inspect before instantiate_type_template, or as a starting point for create_content_type); omit it to get every template's full definition (large). " +
      "Each field carries valueFormat + valueExample. A template's name is the content type name it materialises by default. For the types editors fill in today, see list_content_types.",
    { name: z.string().optional().describe("Template name, e.g. 'FaqPage'. Omit to list all.") },
    async ({ name }) => (name === undefined ? (await listTypeTemplates(db)).map(withFieldFormats) : withFieldFormats(await getTypeTemplate(db, name))));
  tool("create_type_template", "contenttype.manage", "Save a ContentTypeDef as a reusable TEMPLATE in the library — a recipe, not a live type: nothing becomes editable until instantiate_type_template turns it into a content type. Use it to keep a starter/backup of a type or to move it to another instance via export_type_templates; to create a type editors can use right now, call create_content_type instead. The template's name is the type name it materialises by default and must not clash with an existing or built-in template. Instance-wide: requires contenttype.manage and a token for every site. Returns the stored template.", { definition: z.record(z.string(), z.unknown()).describe("Full ContentTypeDef, same shape as create_content_type") },
    async ({ definition }) => { requireCrossSiteToken("The type-template library"); const def = ContentTypeDef.parse(withoutFieldFormats(definition)); const r = await createTypeTemplate(db, ctx(), def); await mcpAudit("type_template.create", null, null, { name: def.name, kind: def.kind }); return r; });
  tool(
    "update_type_template", "contenttype.manage",
    "Replace a stored type template's definition (name and kind are immutable; built-in templates are read-only — copy one under a new name with create_type_template instead). Content types already instantiated from it are NOT changed; re-apply with instantiate_type_template {updateExisting:true}. Requires contenttype.manage and a token for every site. Returns the new definition.",
    { name: z.string().describe("The stored template's name."), definition: z.record(z.string(), z.unknown()).describe("The full updated ContentTypeDef (same shape as create_content_type).") },
    async ({ name, definition }) => { requireCrossSiteToken("The type-template library"); const def = ContentTypeDef.parse(withoutFieldFormats(definition)); const r = await updateTypeTemplate(db, ctx(), name, def); await mcpAudit("type_template.update", null, null, { name }); return r.next; });
  tool(
    "delete_type_template", "contenttype.manage",
    "Permanently delete a stored type template from the library (built-ins can't be deleted). Content types instantiated from it, and their content, are NOT affected — so this only tidies the library; to change or retire a type editors use, edit the type itself with update_content_type. To keep a copy first, export_type_templates {names:[name]}. Returns {ok:true}.",
    { name: z.string().describe("The stored template's name.") },
    async ({ name }) => { requireCrossSiteToken("The type-template library"); await deleteTypeTemplate(db, ctx(), name); await mcpAudit("type_template.delete", null, null, { name }); return { ok: true }; });
  tool(
    "instantiate_type_template", "contenttype.manage",
    "Materialise a type template into a real content type. Default: creates the type under the template's own name. " +
      "If that type already exists the call is REFUSED (409) — pass updateExisting: true to re-apply the template onto the existing type (kind must match; existing content is not migrated), " +
      "or asName: \"OtherName\" to create a type with a DIFFERENT name (must match ^[A-Z][a-zA-Z0-9]*$, e.g. \"CaseStudy\"). " +
      "Pass withBlocks: true to ALSO create the block types the template's content areas reference (recursively; existing types are left untouched) — recommended for built-ins like FaqPage so the set works out of the box. " +
      "Returns {name, action: 'created' | 'updated', type, blocks?}. Browse templates with list_type_templates; to design a type from scratch use create_content_type.",
    {
      name: z.string().describe("Template name"),
      updateExisting: z.boolean().optional().describe("Overwrite the existing type of the same name from the template (default false)"),
      asName: z.string().optional().describe("Create the type under this name instead of the template's"),
      withBlocks: z.boolean().optional().describe("Also create the block types this template's content areas allow-list (default false)"),
    },
    async ({ name, updateExisting, asName, withBlocks }) => { requireCrossSiteToken("Content-type design");
      const r = await instantiateTypeTemplate(db, ctx(), name, { updateExisting, asName, withBlocks });
      await mcpAudit("type_template.instantiate", null, null, { template: name, type: r.name, action: r.action, ...(r.blocks ? { blocks: r.blocks } : {}) });
      return r;
    },
  );
  tool(
    "export_type_templates", "content.read",
    "Export type templates as a portable JSON document ({format, version, exportedAt, templates}) to move them to another Paperboy instance (import_type_templates there) or keep a backup. To read or inspect templates here, list_type_templates is simpler. Omit names to export everything (built-ins included). Read-only.",
    { names: z.array(z.string()).optional().describe("Template names to export (default: all)") },
    async ({ names }) => {
      const templates = await exportTypeTemplates(db, names);
      return { format: TYPE_TEMPLATE_EXPORT_FORMAT, version: TYPE_TEMPLATE_EXPORT_VERSION, exportedAt: new Date().toISOString(), templates };
    },
  );
  tool(
    "import_type_templates", "contenttype.manage",
    "Import type templates from the document export_type_templates produces (on this or another Paperboy instance) into the library. Per-template outcome: new names are created; existing stored templates are skipped unless overwrite: true; built-in names are always skipped (they ship with every instance). Templates are recipes: nothing becomes editable until instantiate_type_template. Requires contenttype.manage and a token for every site. Returns {created, updated, skipped:[{name, reason}]}.",
    {
      templates: z.array(z.record(z.string(), z.unknown())).min(1).max(200).describe("The export document's templates array (full ContentTypeDef objects)"),
      overwrite: z.boolean().optional().describe("Update existing stored templates from the import (default false)"),
    },
    async ({ templates, overwrite }) => { requireCrossSiteToken("The type-template library");
      const defs = templates.map((t) => ContentTypeDef.parse(t));
      const r = await importTypeTemplates(db, ctx(), defs, overwrite ?? false);
      await mcpAudit("type_template.import", null, null, { created: r.created, updated: r.updated, skipped: r.skipped.map((s) => s.name), overwrite: overwrite ?? false });
      return r;
    },
  );
}
