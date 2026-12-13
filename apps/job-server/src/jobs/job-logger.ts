import { db, jobResults } from "@streamystats/database";
import { sql } from "drizzle-orm";

/**
 * Records a job's state in job_results, keeping one row per job id.
 *
 * Jobs report "processing" when they start (and on heartbeats) and a final
 * state when they end. Writing each report as its own row left the
 * "processing" row behind after the job finished, which the stale-job cleanup
 * later turned into a false failure. So a report updates the job's newest row
 * and only inserts when the job has none yet.
 */
export async function logJobResult(
  jobId: string,
  jobName: string,
  status: "completed" | "failed" | "processing",
  result: Record<string, unknown> | null,
  processingTime: number,
  error?: Error | string
) {
  try {
    const errorMessage =
      error instanceof Error ? error.message : error ? String(error) : null;

    const values = {
      jobName,
      status,
      result: result ? JSON.parse(JSON.stringify(result)) : null,
      error: errorMessage,
      processingTime,
    };

    const updated = await db
      .update(jobResults)
      .set(values)
      .where(
        sql`${jobResults.id} = (
          SELECT latest.id FROM job_results latest
          WHERE latest.job_id = ${jobId}
          ORDER BY latest.created_at DESC, latest.id DESC
          LIMIT 1
        )`
      )
      .returning({ id: jobResults.id });

    if (updated.length === 0) {
      await db.insert(jobResults).values({ jobId, ...values });
    }
  } catch (err) {
    console.error("Failed to log job result:", err);
  }
}

/**
 * Matches job_results rows whose job already reached a final state in another
 * row. Rows written before results were kept to one per job can be like this,
 * and the stale-job cleanup must not report those jobs as failed.
 */
export const jobHasNoFinalResult = sql`NOT EXISTS (
  SELECT 1 FROM job_results done
  WHERE done.job_id = ${jobResults.jobId}
    AND done.id <> ${jobResults.id}
    AND done.status IN ('completed', 'failed')
)`;
