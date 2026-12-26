import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { Badge } from "../../ui/badge.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* -------------------------------- Webhooks -------------------------------- */
export function WebhooksPanel() {
  const qc = useQueryClient();
  const toast = useToast();
  const hooks = useQuery({ queryKey: ["webhooks"], queryFn: ({ signal }) => api.webhooks(signal) });
  const [created, setCreated] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  // Form submissions carry visitor personal data, so that event is never part
  // of the catch-all default — it has to be asked for by name here.
  const [sendSubmissions, setSendSubmissions] = useState(false);

  const create = useMutation({
    mutationFn: () => api.createWebhook({ name, url, events: sendSubmissions ? ["content.published", "content.unpublished", "delivery.changed", "form.submitted"] : undefined }),
    onSuccess: (r) => { setCreated(r.secret); setName(""); setUrl(""); setSendSubmissions(false); void qc.invalidateQueries({ queryKey: ["webhooks"] }); },
    onError: (e) => toast.error("Couldn’t create webhook", (e).message),
  });
  const del = useMutation({
    mutationFn: (id: number) => api.deleteWebhook(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["webhooks"] }); toast.success("Webhook removed"); },
    onError: (e) => toast.error("Couldn’t delete", (e).message),
  });

  return (
    <PanelShell
      hint="POSTed (HMAC-SHA256 signed) on publish/unpublish, and on every other change to what the site delivers (moves, sorting, trash, start page, alt text, redirects, settings) — wire up ISR revalidation or a CDN purge. Can also forward form submissions, which is how a submission reaches email or a CRM."
      action={
        <div className="flex items-center gap-1.5">
          <input className="field-input" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Webhook name" />
          <input className="field-input" placeholder="https://…/hook" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Webhook URL" />
          <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
            <input type="checkbox" checked={sendSubmissions} onChange={(e) => setSendSubmissions(e.target.checked)} />
            Send form submissions
          </label>
          <button className="btn-subtle px-2 py-1 text-xs" disabled={!url || !name} onClick={() => create.mutate()}><Icon.Plus width={14} height={14} /> Add</button>
        </div>
      }
    >
      {created && (
        <div className="border-b border-line bg-accent/5 px-4 py-3 text-sm">
          <div className="mb-1 text-xs font-semibold text-accent-700">Signing secret (shown once):</div>
          <code className="block break-all rounded bg-line/60 px-2 py-1 font-mono text-xs">{created}</code>
          <button className="mt-1 text-xs text-muted hover:text-fg" onClick={() => setCreated(null)}>Dismiss</button>
        </div>
      )}
      {(hooks.data ?? []).map((h) => (
        <div key={h.id} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
          <Icon.Link width={15} height={15} className="text-muted" />
          <span className="font-medium text-fg">{h.name}</span>
          <code className="max-w-[280px] truncate rounded bg-line/70 px-1 font-mono text-[11px] text-muted" title={h.url}>{h.url}</code>
          {(h.events ?? []).includes("form.submitted") && <Badge tone="caution">form submissions</Badge>}
          {h.lastStatus != null && <Badge tone={h.lastStatus >= 200 && h.lastStatus < 300 ? "positive" : "critical"}>last {h.lastStatus}</Badge>}
          <button className="ml-auto rounded px-2 py-0.5 text-xs text-danger hover:bg-danger/10" onClick={() => { if (confirm(`Delete webhook “${h.name}”?`)) del.mutate(h.id); }}>Delete</button>
        </div>
      ))}
      {hooks.data?.length === 0 && <p className="p-4 text-sm text-muted">No webhooks.</p>}
    </PanelShell>
  );
}
