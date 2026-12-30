import { db } from "@streamystats/database";
import { sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";

export function skipsStartupFullSync(): boolean {
  const value = Bun.env.SKIP_STARTUP_FULL_SYNC?.toLowerCase();
  return value === "true" || value === "1";
}

/**
 * Settles the jobs a restart cut off. pg-boss only notices once they expire,
 * which takes hours for a full sync: until then it shows as running, and after
 * that it runs once more. Call this before the workers start, as every active
 * job is then one that nothing works on.
 */
export async function settleInterruptedJobs({
  boss,
  replacedJobs,
  schema = "pgboss",
}: {
  boss: PgBoss;
  /** Jobs that startup sends anew, so the old ones needn't run again. */
  replacedJobs: string[];
  schema?: string;
}): Promise<void> {
  const interrupted = await db.execute<{ name: string; ids: string[] }>(
    sql`SELECT name, array_agg(id::text) AS ids FROM ${sql.identifier(schema)}.job WHERE state = 'active' GROUP BY name`
  );

  for (const { name, ids } of interrupted) {
    const isReplaced = replacedJobs.includes(name);
    if (isReplaced) {
      await boss.cancel(name, ids);
    } else {
      // Goes back in the queue if it has retries left
      await boss.fail(name, ids, { message: "Interrupted by a restart" });
    }
    console.info(
      `[pg-boss] interrupted job=${name} count=${ids.length} action=${isReplaced ? "cancel" : "retry"}`
    );
  }
}
