import { useCallback, useState } from "react";
import { Dialog, DialogContent } from "./dialog.js";

export interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
  tone?: "danger" | "primary";
}

export interface ConfirmApi {
  ask: (request: ConfirmRequest) => void;
  dialog: React.ReactNode;
}

export function useConfirm(): ConfirmApi {
  const [pending, setPending] = useState<ConfirmRequest | null>(null);
  const ask = useCallback((request: ConfirmRequest) => setPending(request), []);

  const dialog = pending ? (
    <Dialog open onOpenChange={(open) => !open && setPending(null)}>
      <DialogContent title={pending.title} description={pending.description} size="md">
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={() => setPending(null)}>
            Cancel
          </button>
          <button
            type="button"
            className={pending.tone === "primary" ? "btn-primary" : "btn-danger"}
            onClick={() => {
              const { onConfirm } = pending;
              setPending(null);
              onConfirm();
            }}
          >
            {pending.confirmLabel}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  ) : null;

  return { ask, dialog };
}
