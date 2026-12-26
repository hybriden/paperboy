import {
  AppError,
  audit,
  createTypeTemplate,
  deleteTypeTemplate,
  deliveryFlagDelta,
  exportTypeTemplates,
  getTypeTemplate,
  importTypeTemplates,
  instantiateTypeTemplate,
  listTypeTemplates,
  updateTypeTemplate,
} from "@paperboy/db";
import {
  ContentTypeDef,
  TYPE_TEMPLATE_EXPORT_FORMAT,
  TYPE_TEMPLATE_EXPORT_VERSION,
  TypeTemplateExport,
} from "@paperboy/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requireCsrf, requirePermission, userOf } from "../../security.js";

export function registerTypeTemplateRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ---------------------- content-type template collection -------------- */
  // Reusable ContentTypeDef recipes (per-instance). A template's name is the
  // type name it materialises by default; see instantiateTypeTemplate.
  const TypeTemplateParams = z.object({ name: z.string() });
  const InstantiateTemplateBody = z.object({
    updateExisting: z.boolean().optional(),
    asName: z.string().max(60).optional(),
    withBlocks: z.boolean().optional(),
  });
  const InstantiateTemplateResponse = z.object({
    type: ContentTypeDef,
    name: z.string(),
    action: z.enum(["created", "updated"]),
    blocks: z
      .object({ created: z.array(z.string()), existing: z.array(z.string()), missing: z.array(z.string()) })
      .optional(),
  });
  // Accepts a full export document as-is (format/version/exportedAt are
  // optional and checked, so a pasted export imports without editing).
  const ImportTemplatesBody = z.object({
    format: z.string().optional(),
    version: z.number().optional(),
    exportedAt: z.string().optional(),
    templates: z.array(ContentTypeDef).min(1).max(200),
    overwrite: z.boolean().optional(),
  });
  const ImportTemplatesResponse = z.object({
    created: z.array(z.string()),
    updated: z.array(z.string()),
    skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
  });
  app.get(
    "/type-templates",
    { schema: { tags: ["manage"], response: { 200: z.array(ContentTypeDef) } } },
    async () => listTypeTemplates(app.db),
  );
  // Static route — wins over /type-templates/:name (and "export" can never be
  // a template name: names are PascalCase).
  app.get(
    "/type-templates/export",
    {
      schema: {
        tags: ["manage"],
        querystring: z.object({ names: z.string().optional() }),
        response: { 200: TypeTemplateExport },
      },
    },
    async (req) => {
      const names = req.query.names
        ?.split(",")
        .map((n) => n.trim())
        .filter(Boolean);
      const templates = await exportTypeTemplates(app.db, names);
      return {
        format: TYPE_TEMPLATE_EXPORT_FORMAT,
        version: TYPE_TEMPLATE_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        templates,
      };
    },
  );
  app.post(
    "/type-templates/import",
    {
      preHandler: [requireCsrf, requirePermission("contenttype.manage")],
      schema: { tags: ["manage"], body: ImportTemplatesBody, response: { 200: ImportTemplatesResponse } },
    },
    async (req) => {
      const { version, templates, overwrite } = req.body;
      if (version !== undefined && version !== TYPE_TEMPLATE_EXPORT_VERSION) {
        throw new AppError(
          400,
          "unsupported_export_version",
          `Unsupported type-template export version ${version} — this instance imports version ${TYPE_TEMPLATE_EXPORT_VERSION}. Re-export from a matching Paperboy version.`,
        );
      }
      const result = await importTypeTemplates(app.db, accessCtxOf(req), templates, overwrite ?? false);
      await audit(app.db, { siteId: req.accessCtx?.siteId,
        actorUserId: userOf(req).id,
        action: "type_template.import",
        ip: req.ip,
        detail: {
          created: result.created,
          updated: result.updated,
          skipped: result.skipped.map((s) => s.name),
          overwrite: overwrite ?? false,
        },
      });
      return result;
    },
  );
  app.get(
    "/type-templates/:name",
    { schema: { tags: ["manage"], params: TypeTemplateParams, response: { 200: ContentTypeDef } } },
    async (req) => getTypeTemplate(app.db, req.params.name),
  );
  app.post(
    "/type-templates",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], body: ContentTypeDef, response: { 200: ContentTypeDef } } },
    async (req) => {
      const created = await createTypeTemplate(app.db, accessCtxOf(req), req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "type_template.create", ip: req.ip, detail: { name: created.name, kind: created.kind, fields: created.fields.length } });
      return created;
    },
  );
  app.put(
    "/type-templates/:name",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: TypeTemplateParams, body: ContentTypeDef, response: { 200: ContentTypeDef } } },
    async (req) => {
      const { next, prev } = await updateTypeTemplate(app.db, accessCtxOf(req), req.params.name, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "type_template.update", ip: req.ip, detail: { name: next.name, deliveryDelta: deliveryFlagDelta(prev, next) } });
      return next;
    },
  );
  app.delete(
    "/type-templates/:name",
    { preHandler: [requireCsrf, requirePermission("contenttype.manage")], schema: { tags: ["manage"], params: TypeTemplateParams, response: { 200: z.object({ ok: z.boolean() }) } } },
    async (req) => {
      await deleteTypeTemplate(app.db, accessCtxOf(req), req.params.name);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "type_template.delete", ip: req.ip, detail: { name: req.params.name } });
      return { ok: true };
    },
  );
  app.post(
    "/type-templates/:name/instantiate",
    {
      preHandler: [requireCsrf, requirePermission("contenttype.manage")],
      schema: { tags: ["manage"], params: TypeTemplateParams, body: InstantiateTemplateBody, response: { 200: InstantiateTemplateResponse } },
    },
    async (req) => {
      const result = await instantiateTypeTemplate(app.db, accessCtxOf(req), req.params.name, req.body);
      await audit(app.db, { siteId: req.accessCtx?.siteId, actorUserId: userOf(req).id, action: "type_template.instantiate", ip: req.ip, detail: { template: req.params.name, type: result.name, action: result.action } });
      return result;
    },
  );
}
