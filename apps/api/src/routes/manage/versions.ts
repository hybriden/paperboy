import { getVersion, listVersions, resolveDefaultLocale, searchContent } from "@paperboy/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { accessCtxOf, requirePermission } from "../../security.js";
import { DocParams, LocaleQuery } from "./params.js";

export function registerSearchAndVersionRoutes(appBase: FastifyInstance): void {
  const app = appBase.withTypeProvider<ZodTypeProvider>();

  /* ------------------------------- search ------------------------------- */
  app.get(
    "/content/search",
    {
      preHandler: [requirePermission("content.read")],
      schema: {
        tags: ["manage"],
        querystring: z.object({ q: z.string().min(1).max(200), limit: z.coerce.number().int().min(1).max(50).optional() }),
        response: {
          200: z.array(
            z.object({
              documentId: z.string(),
              type: z.string(),
              kind: z.enum(["page", "block", "global"]),
              name: z.string(),
              locale: z.string(),
              urlPath: z.string().nullable(),
            }),
          ),
        },
      },
    },
    async (req) => searchContent(app.db, accessCtxOf(req), req.query.q, { limit: req.query.limit }),
  );

  /* ------------------------------ versions ------------------------------ */
  app.get(
    "/content/:documentId/versions",
    { schema: { tags: ["manage"], params: DocParams, querystring: LocaleQuery, response: { 200: z.array(z.object({ id: z.number(), versionNumber: z.number(), status: z.string(), isCurrentPublished: z.boolean(), name: z.string(), createdAt: z.string(), createdBy: z.string().nullable(), publishAt: z.string().nullable(), expireAt: z.string().nullable() })) } } },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      const rows = await listVersions(app.db, accessCtxOf(req), req.params.documentId, locale);
      return rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        publishAt: r.publishAt ? r.publishAt.toISOString() : null,
        expireAt: r.expireAt ? r.expireAt.toISOString() : null,
      }));
    },
  );

  // Full payload of one version — powers the compare/diff view.
  app.get(
    "/content/:documentId/versions/:versionId",
    {
      schema: {
        tags: ["manage"],
        params: z.object({ documentId: z.string(), versionId: z.coerce.number() }),
        querystring: LocaleQuery,
        response: {
          200: z.object({
            id: z.number(),
            versionNumber: z.number(),
            status: z.enum(["draft", "published"]),
            isCurrentPublished: z.boolean(),
            name: z.string(),
            slug: z.string().nullable(),
            displayInNav: z.boolean(),
            data: z.record(z.string(), z.unknown()),
            createdAt: z.string(),
            createdBy: z.string().nullable(),
          }),
        },
      },
    },
    async (req) => {
      const locale = req.query.locale ?? (await resolveDefaultLocale(app.db, accessCtxOf(req).siteId));
      return getVersion(app.db, accessCtxOf(req), req.params.documentId, locale, req.params.versionId);
    },
  );
}
