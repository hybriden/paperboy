import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { useUser } from "../../../lib/user.js";
import { Badge } from "../../ui/badge.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* ------------------------------- MCP tokens ------------------------------- */
export function McpTokensPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useUser();
  const tokens = useQuery({ queryKey: ["mcp-tokens"], queryFn: ({ signal }) => api.mcpTokens(signal) });
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites() });
  const activeSite = sites.data?.sites.find((x) => x.id === sites.data?.activeSiteId);
  const [created, setCreated] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [allSites, setAllSites] = useState(false);

  const create = useMutation({
    mutationFn: () => api.createMcpToken(name || "MCP token", allSites),
    onSuccess: (r) => { setCreated(r.token); setName(""); void qc.invalidateQueries({ queryKey: ["mcp-tokens"] }); },
    onError: (e) => toast.error("Couldn’t create token", (e).message),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.revokeMcpToken(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["mcp-tokens"] }); toast.success("Token revoked"); },
    onError: (e) => toast.error("Couldn’t revoke", (e).message),
  });
  return (
    <PanelShell
      title="MCP tokens"
      hint={`Tokens the MCP server presents instead of a password. A new token acts as YOU (${user.email}) and is scoped to ${activeSite ? `the ${activeSite.name} site` : "the active site"} — an agent using it inherits your roles and section scopes there, and can do nothing you couldn’t. For a narrower agent, sign in as that account and mint the token there. Tokens don’t expire; the secret is shown once.`}
      action={
        <div className="flex items-center gap-1.5">
          <input className="field-input" placeholder="Token name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Token name" />
          <select className="field-input" aria-label="Token scope" value={allSites ? "all" : "site"} onChange={(e) => setAllSites(e.target.value === "all")}>
            <option value="site">Only {activeSite?.name ?? "the active site"}</option>
            <option value="all">Every site</option>
          </select>
          <button className="btn-subtle px-2 py-1 text-xs" disabled={create.isPending} onClick={() => create.mutate()}>
            <Icon.Plus width={14} height={14} /> Create
          </button>
        </div>
      }
    >
      {created && (
        <div className="border-b border-line bg-accent/5 px-4 py-3 text-sm">
          <div className="mb-1 text-xs font-semibold text-accent-700">Copy this token now — it won’t be shown again:</div>
          <code className="block break-all rounded bg-line/60 px-2 py-1 font-mono text-xs">{created}</code>
          <p className="mt-2 text-xs text-muted">Use it by running the MCP server with <code className="font-mono">MCP_TOKEN={created.slice(0, 12)}…</code></p>
          <button className="mt-1 text-xs text-muted hover:text-fg" onClick={() => setCreated(null)}>Dismiss</button>
        </div>
      )}
      {(tokens.data ?? []).map((t) => (
        <div key={t.id} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <Icon.Api width={15} height={15} className="shrink-0 text-muted" />
          <span className="font-medium text-fg">{t.name}</span>
          <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-muted">mcp_…</code>
          <span className="text-xs text-muted">acts as {t.email}</span>
          <Badge tone={t.siteId ? "default" : "caution"}>
            {t.siteId ? `site: ${sites.data?.sites.find((x) => x.id === t.siteId)?.name ?? t.siteId}` : "all sites"}
          </Badge>
          <span className="text-[11px] text-muted">{t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleDateString()}` : "never used"}</span>
          {t.revokedAt ? <span className="rounded bg-line px-1.5 py-0.5 text-[11px] text-muted">revoked</span> : null}
          {!t.revokedAt && (
            <button className="ml-auto rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => { if (confirm(`Revoke “${t.name}”?`)) revoke.mutate(t.id); }}>Revoke</button>
          )}
        </div>
      ))}
      {tokens.data?.length === 0 && <p className="p-4 text-sm text-muted">No MCP tokens yet.</p>}
    </PanelShell>
  );
}
