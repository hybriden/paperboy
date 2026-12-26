import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MAIL_PROVIDERS, SMTP_SECURITIES, type SmtpSecurity } from "@paperboy/shared";
import { api, type MailProviderName, type MailStatus } from "../../../lib/api.js";
import { oneOf } from "../../../lib/narrow.js";
import { Callout } from "../../ui/callout.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* ------------------------------- Form email ------------------------------- */
/** null = untouched (shows the saved value). */
interface MailDraft {
  provider: MailProviderName | null;
  from: string | null;
  host: string | null;
  port: string | null;
  security: SmtpSecurity | null;
  user: string | null;
  secret: string;
  domains: string | null;
}

const UNTOUCHED: MailDraft = { provider: null, from: null, host: null, port: null, security: null, user: null, secret: "", domains: null };

const providerOf = (draft: MailDraft, status: MailStatus | undefined): MailProviderName => draft.provider ?? status?.provider ?? "smtp";

/** The provider to save, or undefined to leave it as it is. */
function providerInput(draft: MailDraft, status: MailStatus | undefined): MailProviderName | undefined {
  if (draft.provider) return draft.provider;
  // Only a change to the sending setup itself names a provider: saving just the
  // allowed domains on an env-configured instance must not create a CMS config.
  const { from, host, port, security, user, secret } = draft;
  const setupTouched = [from, host, port, security, user].some((v) => v !== null) || secret.trim() !== "";
  return setupTouched && !status?.provider ? providerOf(draft, status) : undefined;
}

function mailConfigInput(draft: MailDraft, status: MailStatus | undefined): Parameters<typeof api.setMailConfig>[0] {
  const smtp = {
    smtpHost: draft.host ?? undefined,
    smtpPort: draft.port?.trim() ? Number(draft.port) : undefined,
    smtpSecurity: draft.security ?? undefined,
    smtpUser: draft.user ?? undefined,
  };
  return {
    provider: providerInput(draft, status),
    from: draft.from ?? undefined,
    ...(providerOf(draft, status) === "smtp" ? smtp : {}),
    secret: draft.secret.trim() || undefined, // blank = keep
    allowedDomains: draft.domains?.split(/[\s,;]+/).filter(Boolean),
  };
}

function mailStatusText(status: MailStatus | undefined): string {
  if (!status) return "…";
  const via = ({ provider, smtpHost, from }: MailStatus["env"]) => `${provider === "resend" ? "Resend" : `SMTP ${smtpHost ?? ""}`}, from ${from ?? ""}`;
  if (status.source === "db") return `Sending with the settings saved here (${via(status)}).`;
  if (status.source === "env") return `Sending with the environment settings (${via(status.env)}). Settings saved here replace them.`;
  return "No email provider: forms that should email their recipients send nothing.";
}

interface MailFieldsProps {
  status: MailStatus | undefined;
  draft: MailDraft;
  onChange: (p: Partial<MailDraft>) => void;
}

function SenderFields({ status, draft, onChange }: MailFieldsProps) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm" style={{ minWidth: 170 }}>
        <span className="field-label">Provider</span>
        <select className="field-input" aria-label="Email provider" value={providerOf(draft, status)} onChange={(e) => onChange({ provider: oneOf(MAIL_PROVIDERS, e.target.value) })}>
          <option value="smtp">SMTP</option>
          <option value="resend">Resend (API)</option>
        </select>
      </label>
      <label className="grow text-sm" style={{ minWidth: 280 }}>
        <span className="field-label">From</span>
        <input aria-label="From" className="field-input" placeholder="Paperboy <noreply@cms.example.com>" value={draft.from ?? status?.from ?? ""} onChange={(e) => onChange({ from: e.target.value })} />
      </label>
    </div>
  );
}

function SmtpFields({ status, draft, onChange }: MailFieldsProps) {
  const security = draft.security ?? status?.smtpSecurity ?? "starttls";
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="grow text-sm" style={{ minWidth: 220 }}>
        <span className="field-label">SMTP host</span>
        <input aria-label="SMTP host" className="field-input" placeholder="smtp.example.com" value={draft.host ?? status?.smtpHost ?? ""} onChange={(e) => onChange({ host: e.target.value })} />
      </label>
      <label className="text-sm" style={{ minWidth: 170 }}>
        <span className="field-label">Security</span>
        <select aria-label="Security" className="field-input" value={security} onChange={(e) => onChange({ security: oneOf(SMTP_SECURITIES, e.target.value) })}>
          <option value="starttls">STARTTLS (587)</option>
          <option value="tls">TLS (465)</option>
        </select>
      </label>
      <label className="text-sm" style={{ width: 100 }}>
        <span className="field-label">Port</span>
        <input
          aria-label="Port"
          className="field-input"
          inputMode="numeric"
          placeholder={security === "tls" ? "465" : "587"}
          value={draft.port ?? (status?.smtpPort ? String(status.smtpPort) : "")}
          onChange={(e) => onChange({ port: e.target.value })}
        />
      </label>
      <label className="grow text-sm" style={{ minWidth: 200 }}>
        <span className="field-label">User</span>
        <input aria-label="SMTP user" className="field-input" autoComplete="off" value={draft.user ?? status?.smtpUser ?? ""} onChange={(e) => onChange({ user: e.target.value })} />
      </label>
    </div>
  );
}

const SECRET_WORDS: Record<MailProviderName, { label: string; name: string; example: string }> = {
  smtp: { label: "Password", name: "SMTP password", example: "" },
  resend: { label: "API key", name: "Resend API key", example: "re_…" },
};

function SecretAndDomainFields({ status, draft, onChange }: MailFieldsProps) {
  const words = SECRET_WORDS[providerOf(draft, status)];
  const secretSaved = status?.secretSet && draft.provider === null;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="grow text-sm" style={{ minWidth: 280 }}>
        <span className="field-label">{words.label}</span>
        <input
          aria-label={words.name}
          className="field-input"
          type="password"
          autoComplete="off"
          placeholder={secretSaved ? "•••••••• (leave blank to keep)" : words.example}
          value={draft.secret}
          onChange={(e) => onChange({ secret: e.target.value })}
        />
      </label>
      <label className="grow text-sm" style={{ minWidth: 280 }}>
        <span className="field-label">Allowed recipient domains</span>
        <input
          aria-label="Allowed recipient domains"
          className="field-input"
          placeholder="any (e.g. example.com, example.no)"
          value={draft.domains ?? status?.allowedDomains.join(", ") ?? ""}
          onChange={(e) => onChange({ domains: e.target.value })}
        />
      </label>
    </div>
  );
}

/**
 * Settings → Email: where form notification email goes out (#186). The saved
 * settings replace the environment's as a whole; the password / API key is
 * write-only and bound to the host and user it was entered for.
 */
export function MailPanel() {
  const toast = useToast();
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["mail-config"], queryFn: ({ signal }) => api.mailConfig(signal) });
  const status = cfg.data;
  const [draft, setDraft] = useState(UNTOUCHED);
  const patch = (p: Partial<MailDraft>) => setDraft((old) => ({ ...old, ...p }));
  const active = providerOf(draft, status);

  const save = useMutation({
    mutationFn: () => api.setMailConfig(mailConfigInput(draft, status)),
    onSuccess: (s) => {
      qc.setQueryData(["mail-config"], s);
      void qc.invalidateQueries({ queryKey: ["forms"] });
      setDraft(UNTOUCHED);
      toast.success("Email settings saved", s.problem ?? (s.source === "db" ? "Send a test email to check them." : undefined));
    },
    onError: (e) => toast.error("Couldn’t save", (e).message),
  });
  const remove = useMutation({
    mutationFn: () => api.setMailConfig({ provider: null }),
    onSuccess: (s) => {
      qc.setQueryData(["mail-config"], s);
      void qc.invalidateQueries({ queryKey: ["forms"] });
      setDraft(UNTOUCHED);
      toast.success("Saved settings removed", s.source === "env" ? "Form email uses the environment settings." : "No email provider: forms send no email.");
    },
    onError: (e) => toast.error("Couldn’t remove", (e).message),
  });
  const test = useMutation({
    mutationFn: () => api.mailTest(),
    onSuccess: (r) => (r.ok ? toast.success("Test email sent", `Check the inbox of ${r.to}.`) : toast.error("Test email failed", r.message ?? "Unknown error")),
    onError: (e) => toast.error("Couldn’t send", (e).message),
  });

  return (
    <PanelShell hint="Form notification email: a form with “Send email from Paperboy” on emails its recipients on every new submission. SMTP works with practically every provider (Resend, Postmark, SendGrid, Mailgun, Amazon SES, Brevo…); Resend can also be used over its API. The From address must be on a domain verified at the provider.">
      <div className="space-y-4 p-4">
        <div className="flex items-center gap-2 text-sm">
          <span className={`h-2 w-2 rounded-full ${status && status.source !== "none" ? "bg-published" : "bg-draft"}`} />
          <span className="text-muted">{mailStatusText(status)}</span>
        </div>
        {status?.problem && <Callout tone="caution" title="The saved settings aren’t in use">{status.problem}</Callout>}
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <SenderFields status={status} draft={draft} onChange={patch} />
          {active === "smtp" && <SmtpFields status={status} draft={draft} onChange={patch} />}
          <SecretAndDomainFields status={status} draft={draft} onChange={patch} />
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
            <button type="button" className="btn-subtle" disabled={test.isPending || status?.source === "none"} onClick={() => test.mutate()}>
              {test.isPending ? "Sending…" : "Send test email"}
            </button>
            {status?.provider && (
              <button type="button" className="btn-subtle" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove saved settings</button>
            )}
          </div>
          <p className="text-xs text-muted">
            The password or key is stored encrypted and never shown again. Changing the host, port, security or user clears it, so it is only ever sent where it was entered for.
            {" "}Send test email goes to your own address through the active settings. At most {status?.maxPerFormPerHour ?? 20} emails per form per hour; the rest arrive as one summary.
          </p>
        </form>
      </div>
    </PanelShell>
  );
}
