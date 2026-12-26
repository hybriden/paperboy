import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../lib/api.js";
import { useToast } from "../../ui/toast.js";
import { PanelShell } from "./PanelShell.js";

export function PasswordPanel() {
  const toast = useToast();
  const [oldPassword, setOld] = useState("");
  const [newPassword, setNew] = useState("");
  const change = useMutation({
    mutationFn: () => api.changePassword(oldPassword, newPassword),
    onSuccess: () => {
      toast.success("Password changed", "Sign in again with your new password.");
      // All sessions were invalidated server-side; reload to the login screen.
      setTimeout(() => window.location.reload(), 1200);
    },
    onError: (e) => toast.error("Couldn’t change password", (e).message),
  });
  return (
    <PanelShell title="Password" hint="Changing your password signs you out of all sessions.">
      <form
        className="flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => { e.preventDefault(); change.mutate(); }}
      >
        <label className="text-sm">
          <span className="field-label">Current password</span>
          <input aria-label="Current password" className="field-input" type="password" autoComplete="current-password" value={oldPassword} onChange={(e) => setOld(e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="field-label">New password (min 10)</span>
          <input aria-label="New password (min 10)" className="field-input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNew(e.target.value)} />
        </label>
        <button className="btn-primary" disabled={change.isPending || newPassword.length < 10 || !oldPassword}>
          {change.isPending ? "Saving…" : "Change password"}
        </button>
      </form>
    </PanelShell>
  );
}
