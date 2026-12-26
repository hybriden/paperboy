import { Surface } from "../../ui/surface.js";

export function PanelShell({ title, hint, action, children }: { title?: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      {(title || action) && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {title && <h2 className="pane-title">{title}</h2>}
          <div className="ml-auto">{action}</div>
        </div>
      )}
      {hint && <p className="mb-2 text-xs text-muted">{hint}</p>}
      <Surface elevation={1} className="overflow-hidden">{children}</Surface>
    </section>
  );
}
