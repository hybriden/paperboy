import { requiredSampleSize, type ExperimentStatus } from "@paperboy/shared";
import type { BadgeTone } from "../components/ui/badge.js";
import type { ExperimentView } from "./api.js";

export function experimentFor(list: ExperimentView[], area: string, locale: string): ExperimentView | undefined {
  const own = list.filter((e) => e.area === area && e.locale === locale && e.status !== "ended");
  return own.find((e) => e.status === "running" || e.status === "paused") ?? own[0];
}

export function experimentBadge(e: ExperimentView): string {
  const parts = [`Experiment ${e.status}`];
  if (e.status === "running" || e.status === "paused") {
    if (e.verdict.leader) parts.push(`${e.verdict.leader.toUpperCase()} leads`);
    parts.push(e.verdict.complete ? "conclusive" : "not conclusive");
  }
  return parts.join(" · ");
}

export const EXPERIMENT_STATUS_TONE: Record<ExperimentStatus, BadgeTone> = {
  draft: "caution",
  running: "primary",
  paused: "caution",
  ended: "default",
};

export const versionName = (key: string): string => `Version ${key.toUpperCase()}`;

export function pct(rate: number | null, digits = 1): string {
  return rate == null ? "—" : `${(rate * 100).toFixed(digits)} %`;
}

function sign(n: number): string {
  if (n > 0) return "+";
  return n < 0 ? "−" : "";
}

export function liftText(c: { lift: number | null; diffLow: number; diffHigh: number } | null): string {
  if (!c) return "—";
  const pts = (n: number) => `${sign(n)}${Math.abs(n * 100).toFixed(1)}`;
  const lift = c.lift == null ? "n/a" : `${sign(c.lift)}${Math.abs(c.lift * 100).toFixed(1)} %`;
  return `${lift} (95 % interval ${pts(c.diffLow)} to ${pts(c.diffHigh)} pts)`;
}

export function neededPerVersion(baselinePct: string, liftPct: string): number | null {
  const b = Number(baselinePct) / 100;
  const l = Number(liftPct) / 100;
  return baselinePct.trim() && liftPct.trim() ? requiredSampleSize(b, l) : null;
}

export function parseGoal(goal: string): { kind: "form" | "event"; event: string } {
  return goal.startsWith("event:") ? { kind: "event", event: goal.slice(6) } : { kind: "form", event: "" };
}

export const pbabParam = (id: number, arm: string): string => `&pbab=${encodeURIComponent(`${id}:${arm}`)}`;
