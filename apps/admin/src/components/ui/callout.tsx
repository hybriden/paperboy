import type { ReactNode } from "react";
import { Surface, type SurfaceTone } from "./surface.js";

export function Callout({
  tone = "primary",
  title,
  className = "",
  children,
}: {
  tone?: SurfaceTone;
  title?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Surface tone={tone} padding="sm" radius="md" className={`flex items-start gap-2.5 text-sm ${className}`}>
      <div className="min-w-0 flex-1">
        {title && <div className="font-semibold">{title}</div>}
        {children}
      </div>
    </Surface>
  );
}
