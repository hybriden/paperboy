import type { ComponentProps } from "react";

export type SurfaceTone = "default" | "primary" | "positive" | "caution" | "critical";

const toneFill: Record<SurfaceTone, string> = {
  default: "bg-panel text-fg",
  primary: "bg-accent-50 text-accent-700",
  positive: "bg-published-subtle text-published",
  caution: "bg-draft-subtle text-draft",
  critical: "bg-danger-subtle text-danger",
};

const toneBorder: Record<SurfaceTone, string> = {
  default: "border-line",
  primary: "border-accent/30",
  positive: "border-published/30",
  caution: "border-draft/30",
  critical: "border-danger/30",
};

const elevationClass = ["", "shadow-panel", "shadow-pop"] as const;
const radiusClass = { md: "rounded", lg: "rounded-lg" } as const;
const paddingClass = { none: "", sm: "p-3", md: "p-4", lg: "p-5" } as const;

export interface SurfaceProps extends ComponentProps<"div"> {
  tone?: SurfaceTone;
  elevation?: 0 | 1 | 2;
  radius?: keyof typeof radiusClass;
  padding?: keyof typeof paddingClass;
  border?: boolean;
}

export function Surface({
  tone = "default",
  elevation = 0,
  radius = "lg",
  padding = "none",
  border = true,
  className = "",
  children,
  ...rest
}: SurfaceProps) {
  const cls = [
    toneFill[tone],
    border ? `border ${toneBorder[tone]}` : "",
    radiusClass[radius],
    paddingClass[padding],
    elevationClass[elevation],
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls} {...rest}>
      {children}
    </div>
  );
}
