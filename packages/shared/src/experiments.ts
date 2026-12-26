import { z } from "zod";

export const EXPERIMENT_ARMS = ["a", "b", "c", "d"] as const;
export type ExperimentArmKey = (typeof EXPERIMENT_ARMS)[number];
export const EXPERIMENT_STATUSES = ["draft", "running", "paused", "ended"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const EXPERIMENT_MODES = ["cookieless", "consent"] as const;
export type ExperimentMode = (typeof EXPERIMENT_MODES)[number];
export const EXPERIMENT_GOAL = /^(form|event:[a-z0-9_.-]{1,64})$/;

export const DeliveryExperiment = z.object({
  id: z.number(),
  area: z.string(),
  goal: z.string(),
  status: z.enum(EXPERIMENT_STATUSES).optional(),
  arms: z.array(
    z.object({
      key: z.enum(EXPERIMENT_ARMS),
      weight: z.number(),
      blocks: z.array(z.unknown()).optional(),
    }),
  ),
});
export type DeliveryExperiment = z.infer<typeof DeliveryExperiment>;

// Why: The published client has its own copy of this hash, and a difference would give visitors another version than the one counted.
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Why: Without a visitor key everyone gets the control, so search engines always see version A.
export function assignArm(experimentId: number | string, visitorKey: string | null | undefined, arms: ReadonlyArray<{ key: string; weight: number }>): string {
  const control = arms.find((a) => a.key === "a")?.key ?? arms[0]?.key ?? "a";
  const total = arms.reduce((s, a) => s + Math.max(0, a.weight), 0);
  if (!visitorKey || total <= 0) return control;
  const bucket = (fnv1a(`${experimentId}:${visitorKey}`) % 10_000) / 10_000;
  let edge = 0;
  let last = control;
  for (const a of arms) {
    edge += Math.max(0, a.weight) / total;
    if (bucket < edge) return a.key;
    last = a.key;
  }
  return last;
}

function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const normalCdf = (z: number): number => 0.5 * (1 + erf(z / Math.SQRT2));

export function requiredSampleSize(baselineRate: number, mde: number): number | null {
  if (!(baselineRate > 0 && baselineRate < 1) || !(mde > 0)) return null;
  const delta = baselineRate * mde;
  return Math.ceil(Number(((16 * baselineRate * (1 - baselineRate)) / (delta * delta)).toFixed(6)));
}

export interface ArmComparison {
  lift: number | null;
  diffLow: number;
  diffHigh: number;
  pValue: number;
}

export function compareToControl(control: { exposures: number; conversions: number }, arm: { exposures: number; conversions: number }): ArmComparison | null {
  if (control.exposures <= 0 || arm.exposures <= 0) return null;
  // Why: One visitor can convert twice, and a rate above 1 made the interval NaN and the whole list answer 500.
  const rate = (conversions: number, exposures: number) => Math.min(1, conversions / exposures);
  const pa = rate(control.conversions, control.exposures);
  const pb = rate(arm.conversions, arm.exposures);
  const pooled = rate(control.conversions + arm.conversions, control.exposures + arm.exposures);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / control.exposures + 1 / arm.exposures));
  const z = sePooled > 0 ? (pb - pa) / sePooled : 0;
  const se = Math.sqrt((pa * (1 - pa)) / control.exposures + (pb * (1 - pb)) / arm.exposures);
  return {
    lift: pa > 0 ? (pb - pa) / pa : null,
    diffLow: pb - pa - 1.96 * se,
    diffHigh: pb - pa + 1.96 * se,
    pValue: sePooled > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : 1,
  };
}

export function sampleRatioPValue(observed: number[], weights: number[]): number {
  const n = observed.reduce((s, x) => s + x, 0);
  const w = weights.reduce((s, x) => s + x, 0);
  if (n === 0 || w <= 0 || observed.length < 2) return 1;
  let chi2 = 0;
  observed.forEach((o, i) => {
    const e = (n * (weights[i] ?? 0)) / w;
    if (e > 0) chi2 += ((o - e) * (o - e)) / e;
  });
  const df = observed.length - 1;
  const x = chi2;
  if (df === 1) return 1 - erf(Math.sqrt(x / 2));
  if (df === 2) return Math.exp(-x / 2);
  return 1 - erf(Math.sqrt(x / 2)) + Math.sqrt((2 * x) / Math.PI) * Math.exp(-x / 2);
}

export function estimateDaysLeft(needed: number | null, arms: ReadonlyArray<{ weight: number; exposures: number }>, perDay: number | null): number | null {
  const total = arms.reduce((s, a) => s + Math.max(0, a.weight), 0);
  if (needed == null || !perDay || perDay <= 0 || total <= 0) return null;
  let days = 0;
  for (const a of arms) {
    if (a.weight <= 0) continue;
    const missing = needed - a.exposures;
    if (missing > 0) days = Math.max(days, missing / ((perDay * a.weight) / total));
  }
  return Math.ceil(days);
}

export interface ArmResult {
  key: string;
  exposures: number;
  conversions: number;
  rate: number | null;
  comparison: ArmComparison | null;
}

export interface ExperimentVerdict {
  summary: string;
  complete: boolean;
  leader: string | null;
  srmWarning: boolean;
  needed: number | null;
}

const isSignificant = (r: ArmResult): boolean => r.comparison !== null && r.comparison.pValue < 0.05;

function completeSummary(winner: ArmResult | undefined, results: ArmResult[]): string {
  if (winner?.comparison) return `Version ${winner.key.toUpperCase()} converts better than A (p = ${winner.comparison.pValue.toFixed(3)}).`;
  const losersOnly = results.every((r) => !r.comparison || r.comparison.diffHigh < 0 || r.comparison.pValue >= 0.05);
  return losersOnly && results.some(isSignificant) ? "A converts better than the alternatives." : "No significant difference at the planned sample size.";
}

export function experimentVerdict(
  arms: ReadonlyArray<{ key: string; weight: number; exposures: number; conversions: number }>,
  plan: { baselineRate?: number | null; mde?: number | null },
): { verdict: ExperimentVerdict; results: ArmResult[] } {
  const control = arms.find((a) => a.key === "a") ?? arms[0];
  const results: ArmResult[] = arms.map((a) => ({
    key: a.key,
    exposures: a.exposures,
    conversions: a.conversions,
    rate: a.exposures > 0 ? a.conversions / a.exposures : null,
    comparison: control && a.key !== control.key ? compareToControl(control, a) : null,
  }));
  const needed = requiredSampleSize(plan.baselineRate ?? 0, plan.mde ?? 0);
  const fewest = Math.min(...arms.map((a) => a.exposures));
  const srmWarning = sampleRatioPValue(arms.map((a) => a.exposures), arms.map((a) => a.weight)) < 0.001;
  const total = arms.reduce((s, a) => s + a.exposures, 0);
  if (total === 0) {
    return { verdict: { summary: "No visitors counted yet.", complete: false, leader: null, srmWarning: false, needed }, results };
  }
  if (needed == null) {
    return {
      verdict: { summary: "No sample size planned: set today's conversion rate and the lift to detect before reading a winner.", complete: false, leader: null, srmWarning, needed },
      results,
    };
  }
  if (fewest < needed) {
    return { verdict: { summary: `Not conclusive yet: ${fewest} of ${needed} visitors per version.`, complete: false, leader: null, srmWarning, needed }, results };
  }
  if (srmWarning) {
    return {
      verdict: { summary: "The split between versions doesn't match the weights (sample ratio mismatch), so no result can be trusted. Look for caching or bots pinning one version.", complete: true, leader: null, srmWarning, needed },
      results,
    };
  }
  const [winner] = results
    .filter((r) => isSignificant(r) && r.comparison !== null && r.comparison.diffLow > 0)
    .sort((x, y) => (y.rate ?? 0) - (x.rate ?? 0));
  return { verdict: { summary: completeSummary(winner, results), complete: true, leader: winner?.key ?? null, srmWarning, needed }, results };
}
