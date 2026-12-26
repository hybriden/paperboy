import { Separator } from "react-resizable-panels";

export function ResizeHandle({ className = "" }: { className?: string }) {
  return (
    <Separator
      className={`group relative w-1.5 shrink-0 bg-line/40 outline-hidden transition-colors hover:bg-accent/40 data-[separator=active]:bg-accent ${className}`}
      aria-label="Resize panel"
    >
      <span className="absolute inset-y-0 -left-1 -right-1" />
      <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-[8px] leading-[3px] text-muted/60 group-hover:text-accent">⋮</span>
    </Separator>
  );
}
