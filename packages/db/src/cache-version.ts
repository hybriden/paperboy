import { sql } from "drizzle-orm";
import type { Queryable } from "./client.js";
import { must } from "./narrow.js";

export async function nextCv(db: Queryable): Promise<number> {
  const rows = await db.execute<{ v: string | number }>(sql`SELECT nextval('cv_seq') AS v`);
  return Number(must(rows[0], "the next cache version").v);
}
