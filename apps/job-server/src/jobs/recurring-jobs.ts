import { db } from "@streamystats/database";
import { type SQL, sql } from "drizzle-orm";
import type { JobWithMetadata, PgBoss } from "pg-boss";
import { formatError } from "../utils/format-error";

const DEFAULT_SCHEMA = "pgboss";

// The scheduler puts this key on every job it sends for a server. Jobs that
// someone starts by hand have another key or none.
const RECURRING_KEY = "^server-[0-9]+-";

/**
 * pg-boss adds a job each time a schedule is due, also when the previous one is
 * still waiting: its policies against that are fixed when a queue is created,
 * so existing installs can't get one. A sync slower than its schedule would
 * then never catch up, so a run also stands for the ones waiting behind it.
 */
export async function dropWaitingRepeats({
  boss,
  name,
  key,
  schema = DEFAULT_SCHEMA,
}: {
  boss: PgBoss;
  name: string;
  key: string;
  schema?: string;
}): Promise<number> {
  const waiting = await db.execute<{ id: string }>(
    sql`SELECT id::text AS id FROM ${sql.identifier(schema)}.job
        WHERE name = ${name} AND singleton_key = ${key} AND state < 'active'`
  );
  return await deleteJobs({ boss, name, ids: waiting.map(({ id }) => id) });
}

/**
 * Clears what earlier runs of the job server left waiting: of each recurring
 * job only the newest stays, and none of one that startup sends anew. Versions
 * before 2.18.1 sent recurring jobs without a key. Those look like a sync
 * started by hand, so one of them always stays.
 */
export async function dropStaleRecurringJobs({
  boss,
  replacedJobs,
  schema = DEFAULT_SCHEMA,
}: {
  boss: PgBoss;
  /** Jobs that startup sends anew, so the waiting ones needn't run. */
  replacedJobs: string[];
  schema?: string;
}): Promise<void> {
  const job = sql`${sql.identifier(schema)}.job`;
  const schedule = sql`${sql.identifier(schema)}.schedule`;
  const isReplaced: SQL =
    replacedJobs.length > 0
      ? sql`name IN (${sql.join(replacedJobs.map((name) => sql`${name}`), sql`, `)})`
      : sql`false`;

  const stale = await db.execute<{ name: string; ids: string[] }>(sql`
    SELECT name, array_agg(id::text) AS ids FROM (
      SELECT j.id, j.name, j.singleton_key,
        row_number() OVER (
          PARTITION BY j.name, j.singleton_key, CASE WHEN j.singleton_key IS NULL THEN j.data END
          ORDER BY j.created_on DESC, j.id
        ) AS age_rank
      FROM ${job} j
      WHERE j.state < 'active' AND (
        j.singleton_key ~ ${RECURRING_KEY}
        OR (j.singleton_key IS NULL AND EXISTS (
          SELECT 1 FROM ${schedule} s
          WHERE s.name = j.name AND s.key LIKE 'server-%' AND s.data::jsonb = j.data::jsonb
        ))
      )
    ) waiting
    WHERE age_rank > 1 OR (singleton_key IS NOT NULL AND ${isReplaced})
    GROUP BY name
  `);

  for (const { name, ids } of stale) {
    await deleteJobs({ boss, name, ids });
    console.info(`[pg-boss] stale job=${name} count=${ids.length} action=delete`);
  }
}

/** Runs a recurring job once for all the copies of it that are waiting. */
export function withoutRepeats<T, R>({
  boss,
  handler,
  schema = DEFAULT_SCHEMA,
}: {
  boss: PgBoss;
  handler: (job: JobWithMetadata<T>) => Promise<R>;
  schema?: string;
}) {
  return async ([job]: JobWithMetadata<T>[]): Promise<R> => {
    const key = job.singletonKey;
    if (key && new RegExp(RECURRING_KEY).test(key)) {
      try {
        const count = await dropWaitingRepeats({ boss, name: job.name, key, schema });
        if (count > 0) {
          console.info(`[pg-boss] repeated job=${job.name} key=${key} count=${count} action=delete`);
        }
      } catch (error) {
        // The sync itself matters more than what waits behind it
        console.error(`[pg-boss] repeated job=${job.name} key=${key} error=${formatError(error)}`);
      }
    }
    return await handler(job);
  };
}

async function deleteJobs({
  boss,
  name,
  ids,
}: {
  boss: PgBoss;
  name: string;
  ids: string[];
}): Promise<number> {
  if (ids.length > 0) await boss.deleteJob(name, ids);
  return ids.length;
}
