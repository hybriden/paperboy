import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../../../lib/api.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

/* --------------------------- Two-factor auth ------------------------------ */
/** Everything shown while 2FA is on. */
function EnabledStep({ backupCodesRemaining }: { backupCodesRemaining: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [disablePw, setDisablePw] = useState("");
  const disable = useMutation({
    mutationFn: () => api.mfaDisable(disablePw),
    onSuccess: () => { setDisablePw(""); void qc.invalidateQueries({ queryKey: ["mfa-status"] }); toast.success("Two-factor disabled"); },
    onError: (e) => toast.error("Couldn’t disable", (e).message),
  });
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-published"><span className="h-2 w-2 rounded-full bg-published" /> 2FA is <strong>on</strong>. {backupCodesRemaining} backup codes remaining.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); disable.mutate(); }}>
        <label className="text-sm"><span className="field-label">Confirm password to disable</span>
          <input aria-label="Confirm password to disable" className="field-input" type="password" autoComplete="current-password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} /></label>
        <button className="btn-ghost text-danger" disabled={disable.isPending || !disablePw}>Disable 2FA</button>
      </form>
    </div>
  );
}

function StartStep({ onStarted }: { onStarted: (enrolment: Enrolment) => void }) {
  const toast = useToast();
  const setup = useMutation({
    mutationFn: () => api.mfaSetup(),
    onSuccess: onStarted,
    onError: (e) => toast.error("Couldn’t start setup", (e).message),
  });
  return (
    <div className="flex items-center justify-between gap-4">
      <p className="text-muted">Two-factor is <strong>off</strong>. Add an authenticator app for stronger account security.</p>
      <button className="btn-primary shrink-0" disabled={setup.isPending} onClick={() => setup.mutate()}>{setup.isPending ? "…" : "Enable 2FA"}</button>
    </div>
  );
}

function QrStep({ secret, uri, onEnabled, onCancel }: Enrolment & { onEnabled: (backupCodes: string[]) => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [code, setCode] = useState("");
  // Enabling 2FA re-auths too, so a stolen session can't enrol its own
  // authenticator and lock the real owner out of a passwordless-login account.
  const [enablePw, setEnablePw] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => { codeRef.current?.focus(); }, []);
  const enable = useMutation({
    mutationFn: () => api.mfaEnable(code.trim(), enablePw),
    onSuccess: (r) => { onEnabled(r.backupCodes); void qc.invalidateQueries({ queryKey: ["mfa-status"] }); },
    onError: (e) => { toast.error("Couldn’t enable 2FA", (e).message); setCode(""); },
  });
  return (
    <div className="space-y-3">
      <p className="text-muted">Scan with Google Authenticator, 1Password, Authy, etc. — then enter the 6-digit code.</p>
      <div className="flex items-start gap-5">
        <div className="rounded-lg bg-white p-3">{uri && <QRCodeSVG value={uri} size={168} level="M" />}</div>
        <div className="space-y-2 text-xs">
          <div className="text-muted">Can’t scan? Enter this key manually:</div>
          <code className="block break-all rounded bg-line/60 px-2 py-1 font-mono">{secret}</code>
          <form className="flex flex-wrap items-end gap-2 pt-2" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
            <label><span className="field-label">6-digit code</span>
              <input ref={codeRef} aria-label="6-digit code" className="field-input w-32 text-center font-mono tracking-widest" value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" /></label>
            <label><span className="field-label">Your password</span>
              <input aria-label="Confirm your password to enable" className="field-input w-44" type="password" autoComplete="current-password" value={enablePw} onChange={(e) => setEnablePw(e.target.value)} /></label>
            <button className="btn-primary" disabled={enable.isPending || code.trim().length < 6 || !enablePw}>{enable.isPending ? "…" : "Verify & enable"}</button>
            <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
          </form>
        </div>
      </div>
    </div>
  );
}

function BackupStep({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="space-y-3">
      <p className="font-semibold text-fg">✅ Two-factor is enabled. Save these one-time backup codes somewhere safe:</p>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
        {codes.map((c) => <code key={c} className="rounded bg-line/60 px-2 py-1 text-center font-mono text-xs">{c}</code>)}
      </div>
      <p className="text-xs text-muted">Each code works once if you lose your authenticator. They won’t be shown again.</p>
      <button className="btn-primary" onClick={onDone}>Done</button>
    </div>
  );
}

interface Enrolment {
  secret: string;
  uri: string;
}

type Step = { name: "idle" } | ({ name: "qr" } & Enrolment) | { name: "backup"; codes: string[] };

function StepBody({ step, setStep }: { step: Step; setStep: (s: Step) => void }) {
  const status = useQuery({ queryKey: ["mfa-status"], queryFn: ({ signal }) => api.mfaStatus(signal) });
  // Error/loading FIRST. `status.data?.enabled` is undefined on a failed
  // fetch, which fell through to the "Two-factor is off" branch below and
  // told a user who HAS 2FA on that they don't — while offering to enrol
  // again. Unknown state must read as unknown.
  if (status.isError) {
    return (
      <p className="text-danger">
        Couldn’t read your two-factor status. This panel isn’t showing your real setting — reload to try again.
      </p>
    );
  }
  if (status.isLoading) return <p className="text-muted" aria-busy="true">Checking your two-factor status…</p>;
  if (step.name === "backup") return <BackupStep codes={step.codes} onDone={() => setStep({ name: "idle" })} />;
  if (status.data?.enabled) return <EnabledStep backupCodesRemaining={status.data.backupCodesRemaining} />;
  if (step.name === "idle") return <StartStep onStarted={(enrolment) => setStep({ name: "qr", ...enrolment })} />;
  return (
    <QrStep
      secret={step.secret}
      uri={step.uri}
      onEnabled={(codes) => setStep({ name: "backup", codes })}
      onCancel={() => setStep({ name: "idle" })}
    />
  );
}

export function TwoFactorPanel() {
  const [step, setStep] = useState<Step>({ name: "idle" });
  return (
    <PanelShell title="Two-factor authentication" hint="Require a time-based code from an authenticator app at sign-in.">
      <div className="p-4 text-sm">
        <StepBody step={step} setStep={setStep} />
      </div>
    </PanelShell>
  );
}
