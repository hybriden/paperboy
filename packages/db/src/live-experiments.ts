import type { ExperimentArmKey, ExperimentStatus } from "@paperboy/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { experiment, experimentArm } from "./schema.js";

type ArmRow = typeof experimentArm.$inferSelect;

export async function armsOf(db: Database, ids: number[]): Promise<Map<number, ArmRow[]>> {
  const map = new Map<number, ArmRow[]>(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  const rows = await db.select().from(experimentArm).where(inArray(experimentArm.experimentId, ids)).orderBy(asc(experimentArm.key));
  for (const r of rows) map.get(r.experimentId)?.push(r);
  return map;
}

/* ------------------------------- delivery --------------------------------- */

export interface LiveExperiment {
  id: number;
  documentId: string;
  locale: string;
  area: string;
  goal: string;
  status: ExperimentStatus;
  cv: number;
  arms: { key: ExperimentArmKey; weight: number; blocks: unknown[] | null }[];
}

/** The experiments delivery ships for a site: running ones, plus drafts and paused ones under preview. */
export async function liveExperiments(db: Database, siteId: string, preview: boolean): Promise<LiveExperiment[]> {
  const rows = await db
    .select()
    .from(experiment)
    .where(and(eq(experiment.siteId, siteId), inArray(experiment.status, preview ? ["draft", "running", "paused"] : ["running"])));
  const arms = await armsOf(db, rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id,
    documentId: r.documentId,
    locale: r.locale,
    area: r.area,
    goal: r.goal,
    status: r.status,
    cv: r.cv,
    arms: (arms.get(r.id) ?? []).map((a) => ({ key: a.key, weight: a.weight, blocks: a.blocks ?? null })),
  }));
}
