import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Permission, ROLE_PERMISSIONS, RoleName, redactForLog } from "@paperboy/shared";
import { z } from "zod";
import { ctx, ctxForSite, cur, need, scope } from "./session.js";
import {
  INSTANCE_WIDE_TOOLS,
  RETIRED_TOOLS,
  TOOLSET_NAMES,
  TOOLSET_OF,
  type Toolset,
  bootToolsets,
  toolAnnotations,
  toolsetList,
} from "./toolsets.js";
import { errorMessage } from "./errors.js";

type ToolRegistration = { name: string; toolset: Toolset; permission: Permission | null; register: (server: McpServer) => void };
const registrations: ToolRegistration[] = [];

const SITE_ARG = z
  .string()
  .optional()
  .describe(
    "Site slug or id to act in (multisite). Omit to use this server's default site. Call list_sites to see what exists — an empty tree or search usually means the wrong site, not missing content.",
  );

export function tool<S extends z.ZodRawShape>(
  name: string,
  permission: Permission | null,
  description: string,
  shape: S,
  run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
): void {
  const toolset = TOOLSET_OF.get(name);
  if (!toolset) throw new Error(`MCP tool ${name} is in no toolset: add it to TOOLSETS in apps/mcp/src/toolsets.ts`);
  const argsSchema = z.object(shape);
  registrations.push({ name, toolset, permission, register: (server) => {
    const cb = async (raw: Record<string, unknown>) => {
      try {
        const args = argsSchema.parse(raw);
        const site = SITE_ARG.parse(raw.site);
        const result = await scope.run(
          site ? { ...cur(), ctx: await ctxForSite(site) } : cur(),
          () => {
            // Why: Roles can change after the session listed its tools, so the permission is checked again on every call.
            if (permission) need(permission);
            return run(args);
          },
        );
        // Why: Null means nothing matched and must reach the agent as null, never as a success.
        return { content: [{ type: "text" as const, text: JSON.stringify(result === undefined ? { ok: true } : result, null, 2) }] };
      } catch (err) {
        const msg = errorMessage(err);
        console.error(`[paperboy-mcp] tool ${name} failed: ${msg}\n  args: ${JSON.stringify(redactForLog(raw))?.slice(0, 4000)}`);
        return { content: [{ type: "text" as const, text: `Error: ${msg}` }], isError: true as const };
      }
    };
    const inputSchema: z.ZodRawShape = INSTANCE_WIDE_TOOLS.has(name) ? shape : { ...shape, site: SITE_ARG };
    server.registerTool(name, { description: withPermission(description, permission), inputSchema, annotations: toolAnnotations(name) }, cb);
  } });
}

function withPermission(description: string, permission: Permission | null): string {
  if (!permission || description.includes(permission)) return description;
  const roles = RoleName.options.filter((role) => ROLE_PERMISSIONS[role].includes(permission));
  const scoped = roles.includes("Author") && permission.startsWith("content.") ? " — an Author only within their own sections" : "";
  return `${description} Requires the ${permission} permission (${roles.join(", ")}${scoped}).`;
}

export function buildServer(toolsets: ReadonlySet<Toolset> = bootToolsets): McpServer {
  const others = TOOLSET_NAMES.filter((n) => !toolsets.has(n));
  const server = new McpServer(
    { name: "paperboy", version: "0.1.0" },
    {
      instructions:
        `Paperboy CMS. Listing the ${toolsetList(toolsets)} toolset(s).` +
        (others.length ? ` Also available: ${others.join(", ")} (set PAPERBOY_TOOLSETS on the server or ?toolsets= on the MCP URL, e.g. ?toolsets=${toolsetList(toolsets)},${others[0]}; "all" lists everything).` : ""),
    },
  );
  const granted = new Set(ctx().permissions);
  const unlisted = new Map<string, string>(Object.entries(RETIRED_TOOLS));
  for (const { name, toolset, permission, register } of registrations) {
    if (permission && !granted.has(permission)) continue;
    if (toolsets.has(toolset)) {
      register(server);
    } else {
      const wanted = toolsetList([...toolsets, toolset]);
      unlisted.set(name, `${name} is in the "${toolset}" toolset, which this connection doesn't list. Enable it with PAPERBOY_TOOLSETS=${wanted} on the server, or ?toolsets=${wanted} on the MCP URL.`);
    }
  }
  answerUnlistedTools(server, unlisted);
  return server;
}

const CalledTool = z.object({ params: z.object({ name: z.string() }) });

// Why: The SDK has no hook for unlisted tools, so this wraps its internal tools/call handler, which an upgrade may move.
function answerUnlistedTools(server: McpServer, unlisted: ReadonlyMap<string, string>): void {
  const handlers: unknown = Reflect.get(server.server, "_requestHandlers");
  if (!(handlers instanceof Map)) throw new Error("The MCP SDK no longer keeps its request handlers in Server._requestHandlers");
  const inner: unknown = handlers.get("tools/call");
  if (inner === undefined) return;
  if (typeof inner !== "function") throw new Error("The MCP SDK's tools/call handler is not a function");
  handlers.set("tools/call", (request: unknown, extra: unknown): unknown => {
    const name = CalledTool.safeParse(request).data?.params.name ?? "";
    const why = unlisted.get(name);
    if (!why) {
      const answer: unknown = Reflect.apply(inner, undefined, [request, extra]);
      return answer;
    }
    console.error(`[paperboy-mcp] tool ${name} refused: ${why}`);
    return Promise.resolve({ content: [{ type: "text", text: `Error: ${why}` }], isError: true });
  });
}

export function assertEveryToolRegistered(): void {
  const registered = new Set(registrations.map((r) => r.name));
  const missing = [...TOOLSET_OF.keys()].filter((name) => !registered.has(name));
  if (missing.length) throw new Error(`TOOLSETS names tools that are not registered: ${missing.join(", ")}`);
}
