import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { api, type FormRow } from "../../../lib/api.js";
import { Icon } from "../../../lib/icons.js";
import { useUser } from "../../../lib/user.js";
import { FormSubmissions, SubmissionsLoadError } from "../../FormSubmissions.js";
import { Badge } from "../../ui/badge.js";
import { PanelShell } from "./PanelShell.js";

type Notify = FormRow["notify"];

function emailText({ email, recipients }: Notify): string {
  switch (email) {
    case "off":
      return "Email off";
    case "no-recipients":
      return "Email on, but no recipients";
    case "no-provider":
      return "Email on, but no email provider is set up (Settings → Email)";
    case "on":
      return `Email to ${recipients}`;
  }
}

function lastEmailText({ status, at, error, nextAttemptAt }: NonNullable<Notify["lastEmail"]>): string {
  const when = (iso: string) => new Date(iso).toLocaleString();
  if (status === "sent") return `last sent ${when(at)}${error ? ` (${error})` : ""}`;
  if (status === "failed") return `last email failed: ${error ?? "unknown error"}`;
  return nextAttemptAt && error ? `last attempt failed (${error}), retrying ${when(nextAttemptAt)}` : "sending…";
}

/** Who hears about this form's submissions, and how the last email went. */
function FormNotifyLine({ notify }: { notify: FormRow["notify"] }) {
  const last = notify.lastEmail;
  const email = emailText(notify);
  const lastText = last && lastEmailText(last);
  return (
    <div className={`truncate text-[11px] ${last?.status === "failed" ? "text-danger" : "text-muted"}`} title={[email, lastText].filter(Boolean).join(" · ")}>
      {!notify.published ? "Not published" : [email, notify.webhooks ? "integrations" : null, notify.email === "on" ? lastText : null].filter(Boolean).join(" · ")}
    </div>
  );
}

function FormList({ forms, onOpen }: { forms: UseQueryResult<FormRow[]>; onOpen: (formId: string) => void }) {
  // A failed load must not read as "no forms" — unknown state stays unknown.
  if (forms.isError) {
    return (
      <div className="p-4">
        <SubmissionsLoadError error={forms.error} subject="site" />
      </div>
    );
  }
  if (forms.isLoading) return <p className="p-4 text-sm text-muted">Loading…</p>;
  const rows = forms.data ?? [];
  if (rows.length === 0) return <p className="p-4 text-sm text-muted">No forms on this site yet. Create a Form block to start collecting.</p>;
  return rows.map((f) => (
    <div key={f.formId} className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0">
      <Icon.Block width={15} height={15} className="shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-fg">{f.name}</div>
        <FormNotifyLine notify={f.notify} />
      </div>
      {f.notify.published && f.notify.email !== "on" && !f.notify.webhooks && <Badge tone="caution">Nobody is notified</Badge>}
      <span className="shrink-0 text-[11px] text-muted">
        {f.lastAt ? `last ${new Date(f.lastAt).toLocaleString()}` : "nothing yet"}
      </span>
      <Badge tone={f.submissions > 0 ? "primary" : "default"}>
        <span className="tnum">{f.submissions}</span>
      </Badge>
      <button className="rounded px-2 py-0.5 text-xs text-accent-700 hover:bg-accent/10" onClick={() => onOpen(f.formId)}>
        Open
      </button>
    </div>
  ));
}

/* ---------------------------- Form submissions -----------------------------
 * The cross-form entry point: which forms exist and how much each has
 * collected. Opening one shows exactly the panel the Form document's own
 * "Submissions" tab renders — one component, two ways in.
 */
export function FormSubmissionsPanel() {
  const { user } = useUser();
  const canManage = user.permissions.includes("submission.manage");
  // The open form lives in the URL (?form=<id>), so a notification email can link straight to it.
  const [params, setParams] = useSearchParams();
  const forms = useQuery({ queryKey: ["forms"], queryFn: ({ signal }) => api.forms(signal) });
  const openForm = forms.data?.find((f) => f.formId === params.get("form")) ?? null;

  if (openForm) {
    return (
      <section className="mb-8">
        <button className="btn-ghost mb-3 px-1 text-sm" onClick={() => setParams({})}>
          <Icon.Chevron width={14} height={14} className="rotate-180" /> All forms
        </button>
        <div className="mb-3">
          <div className="eyebrow">Form</div>
          <h3 className="section-title mt-1">{openForm.name}</h3>
        </div>
        <FormSubmissions key={openForm.formId} formId={openForm.formId} canManage={canManage} />
      </section>
    );
  }

  return (
    <PanelShell
      hint="What visitors sent through this site’s forms. Personal data — read it, act on it, and delete it when you no longer need it."
    >
      <FormList forms={forms} onOpen={(formId) => setParams({ form: formId })} />
    </PanelShell>
  );
}
