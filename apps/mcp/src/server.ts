import { createServer as createHttpServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { getAccessContext, getSiteById, getSiteBySlug, schemaTables, verifyLogin, verifyMcpToken } from "@paperboy/db";
import {
  MCP_HTTP_PATH,
  MCP_HTTP_PORT,
  MCP_LOGIN,
  MCP_PUBLIC_URL,
  MCP_TOKEN,
  OAUTH_RESOURCE,
  PAPERBOY_SITE,
  PUBLIC_URL,
} from "./config.js";
import { type BootIdentity, type Scope, ctx, db, scope, setBootScope } from "./session.js";
import { parseToolsets } from "./toolsets.js";
import { assertEveryToolRegistered, buildServer } from "./registry.js";
import { bearerOk } from "./bearer.js";
import { errorMessage } from "./errors.js";
import { HttpError, makeMcpHttpHandler, sweepIdleSessions } from "./http-handler.js";
import { registerAdminTools } from "./tools/admin.js";
import { registerAssistTools } from "./tools/assist.js";
import { registerContentTools } from "./tools/content.js";
import { registerContentTypeTools } from "./tools/content-types.js";
import { registerDeliveryTools } from "./tools/delivery.js";
import { registerExperimentTools } from "./tools/experiments.js";
import { registerFormTools } from "./tools/forms.js";
import { registerMediaTools } from "./tools/media.js";
import { registerRedirectTools } from "./tools/redirects.js";
import { registerSiteTools } from "./tools/site.js";

registerContentTools();
registerContentTypeTools();
registerFormTools();
registerMediaTools();
registerDeliveryTools();
registerSiteTools();
registerRedirectTools();
registerExperimentTools();
registerAdminTools();
registerAssistTools();

async function resolveActiveSiteId(bootTokenSiteId: string | null): Promise<string | undefined> {
  if (!PAPERBOY_SITE) return bootTokenSiteId ?? undefined;
  const found = (await getSiteById(db, PAPERBOY_SITE)) ?? (await getSiteBySlug(db, PAPERBOY_SITE));
  if (found && bootTokenSiteId && found.id !== bootTokenSiteId) {
    console.error(
      `[paperboy-mcp] PAPERBOY_SITE "${PAPERBOY_SITE}" conflicts with this token, which is scoped to site ${bootTokenSiteId}.`,
    );
    process.exit(1);
  }
  if (found) return found.id;
  const known = (await db.select({ id: schemaTables.site.id, slug: schemaTables.site.slug }).from(schemaTables.site))
    .map((x) => `${x.slug} (${x.id})`)
    .join(", ");
  console.error(
    `[paperboy-mcp] PAPERBOY_SITE "${PAPERBOY_SITE}" is not a site in this instance. Set it to one of these slugs or ids: ${known || "none"}`,
  );
  process.exit(1);
}

function oauthResourceServer(resource: string, httpPath: string) {
  const url = new URL(resource);
  const issuer = PUBLIC_URL ?? url.origin;
  const metadataUrl = `${url.origin}/.well-known/oauth-protected-resource${url.pathname === "/" ? "" : url.pathname}`;
  return {
    challenge: `Bearer resource_metadata="${metadataUrl}"`,
    resourceMetadata: {
      paths: ["/.well-known/oauth-protected-resource", `/.well-known/oauth-protected-resource${httpPath}`, `/.well-known/oauth-protected-resource${url.pathname}`],
      body: {
        resource,
        authorization_servers: [issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp"],
        resource_name: "Paperboy MCP",
      },
    },
  };
}

async function bootIdentity(): Promise<BootIdentity | null> {
  if (MCP_TOKEN) {
    const verified = await verifyMcpToken(db, MCP_TOKEN);
    if (!verified) {
      console.error("[paperboy-mcp] MCP_TOKEN is invalid or revoked");
      process.exit(1);
    }
    return { userId: verified.userId, siteId: verified.siteId };
  }
  if (MCP_LOGIN) return { userId: await verifyLogin(db, MCP_LOGIN.email, MCP_LOGIN.password), siteId: null };
  return null;
}

async function main(): Promise<void> {
  assertEveryToolRegistered();
  const boot = await bootIdentity();
  const activeSiteId = await resolveActiveSiteId(boot?.siteId ?? null);
  const bootScope: Scope = boot
    ? { ctx: { ...(await getAccessContext(db, boot.userId, activeSiteId)), via: "mcp" }, tokenSiteId: boot.siteId }
    :
      { ctx: { userId: "", permissions: [], siteId: activeSiteId ?? "site_default", siteWide: false, readSiteWide: false, sections: [], via: "mcp" }, tokenSiteId: null };
  setBootScope(bootScope);
  console.error(
    boot
      ? `[paperboy-mcp] authenticated (${boot.userId}) via ${MCP_TOKEN ? "token" : "password"} — ${ctx().permissions.length} permissions, site ${ctx().siteId}`
      : `[paperboy-mcp] no process identity — every request signs in with OAuth (${MCP_PUBLIC_URL})`,
  );

  if (MCP_HTTP_PORT) {
    if (!MCP_TOKEN && !OAUTH_RESOURCE) {
      console.error("[paperboy-mcp] MCP_HTTP_PORT requires MCP_TOKEN (used as the Bearer credential), or PUBLIC_URL for OAuth sign-in");
      process.exit(1);
    }
    const sessions = new Map<string, StreamableHTTPServerTransport>();
    const lastSeen = new Map<string, number>();
    const SESSION_IDLE_MS = 30 * 60_000;
    const MAX_SESSIONS = 256;
    const reaper = setInterval(() => {
      const closed = sweepIdleSessions(sessions, lastSeen, Date.now(), SESSION_IDLE_MS, MAX_SESSIONS);
      if (closed) console.error(`[paperboy-mcp] reaped ${closed} idle/over-cap session(s)`);
    }, 5 * 60_000);
    if (typeof reaper.unref === "function") reaper.unref();
    const handle = makeMcpHttpHandler({
      httpPath: MCP_HTTP_PATH,
      authorize: async (req) => {
        const check = await bearerOk(req, boot);
        if (!check.ok) return null;
        const store = scope.getStore();
        if (store) {
          store.tokenSiteId = check.siteId;
          store.ctx = { ...(await getAccessContext(db, check.userId, check.siteId ?? activeSiteId)), via: "mcp" };
        }
        return check.userId;
      },
      ...(OAUTH_RESOURCE ? oauthResourceServer(OAUTH_RESOURCE, MCP_HTTP_PATH) : {}),
      buildServer: (req) => {
        const asked = new URL(req.url ?? "/", "http://mcp").searchParams.get("toolsets");
        if (asked === null) return buildServer();
        try {
          return buildServer(parseToolsets(asked));
        } catch (err) {
          throw new HttpError(400, errorMessage(err));
        }
      },
      sessions,
      lastSeen,
    });
    const http = createHttpServer((req, res) => {
      const store: Scope = { ...bootScope };
      void scope.run(store, () => handle(req, res)).catch((err: unknown) => {
        console.error("[paperboy-mcp] unhandled request error:", err);
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "internal error" }));
        }
      });
    });
    http.listen(MCP_HTTP_PORT, () => console.error(`[paperboy-mcp] ready on http :${MCP_HTTP_PORT}${MCP_HTTP_PATH}`));
  } else {
    const server = buildServer();
    await server.connect(new StdioServerTransport());
    console.error("[paperboy-mcp] ready on stdio");
  }
}
process.on("unhandledRejection", (reason) => {
  console.error("[paperboy-mcp] unhandledRejection:", reason);
});

main().catch((err: unknown) => {
  console.error("[paperboy-mcp] fatal:", err);
  process.exit(1);
});
