import { type Logger, sql as sqlTag } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export type Database = ReturnType<typeof createDb>["db"];
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
// Why: Inside a transaction pass `tx`: borrowing a second pool connection deadlocks the API when the pool is full.
export type Queryable = Database | Transaction;

export function createDb(connectionString: string, opts: { max?: number; logger?: Logger } = {}) {
  const sql = postgres(connectionString, { max: opts.max ?? 10 });
  const db = drizzle(preparedByDefault(sql), { schema, logger: opts.logger });
  return { db, sql };
}

// Why: Unprepared, a query with parameters costs two round trips; one without may hold several statements and cannot be prepared.
function preparedByDefault<T extends postgres.Sql | postgres.TransactionSql>(client: T): T {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "unsafe") {
        return (query: string, params?: Parameters<postgres.Sql["unsafe"]>[1], options?: { prepare?: boolean }) =>
          target.unsafe(query, params, { ...options, prepare: (params?.length ?? 0) > 0 || options?.prepare === true });
      }
      if (prop === "begin" || prop === "savepoint") {
        return (...args: unknown[]) => {
          const fn = args.pop();
          const method: unknown = Reflect.get(target, prop, target);
          if (typeof fn !== "function" || typeof method !== "function") throw new TypeError(`postgres.js ${prop}() needs a callback`);
          const inTransaction = (tx: postgres.TransactionSql): unknown => Reflect.apply(fn, undefined, [preparedByDefault(tx)]);
          const result: unknown = Reflect.apply(method, target, [...args, inTransaction]);
          return result;
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      const bound: unknown = typeof value === "function" ? value.bind(target) : value;
      return bound;
    },
  });
}

export async function ping(db: Database): Promise<void> {
  await db.execute(sqlTag`SELECT 1`);
}
