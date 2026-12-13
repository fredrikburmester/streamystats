import { mock } from "bun:test";
import assert from "node:assert/strict";
import * as schema from "@streamystats/database/schema";
import { and, eq, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const dialect = new PgDialect();
type Row = {
  id: number;
  jobId: string;
  jobName: string;
  status: string;
  result: unknown;
  error: string | null;
  processingTime: number;
};
const rows: Row[] = [];
let nextId = 1;

const database = {
  update: () => ({
    set: (values: Omit<Row, "id" | "jobId">) => ({
      where: (condition: SQL) => ({
        returning: async () => {
          const { params } = dialect.sqlToQuery(condition);
          const latest = rows.filter((row) => row.jobId === params[0]).at(-1);
          if (!latest) return [];
          Object.assign(latest, values);
          return [{ id: latest.id }];
        },
      }),
    }),
  }),
  insert: () => ({
    values: async (values: Omit<Row, "id">) => {
      rows.push({ id: nextId++, ...values });
    },
  }),
};
mock.module("@streamystats/database", () => ({ ...schema, db: database }));

const { logJobResult, jobHasNoFinalResult } = await import("../job-logger");

await logJobResult("job-a", "generate-item-embeddings", "processing", { status: "starting" }, 0);
await logJobResult("job-a", "generate-item-embeddings", "processing", { lastHeartbeat: "t1" }, 30_000);
await logJobResult("job-b", "jellyfin-people-sync", "processing", { status: "starting" }, 0);
await logJobResult("job-a", "generate-item-embeddings", "completed", { processed: 3 }, 60_000);
await logJobResult("job-b", "jellyfin-people-sync", "failed", null, 5_000, new Error("boom"));

assert.equal(rows.length, 2, "one row per job id");
assert.deepEqual(
  rows.map((row) => [row.jobId, row.status, row.processingTime, row.error]),
  [
    ["job-a", "completed", 60_000, null],
    ["job-b", "failed", 5_000, "boom"],
  ],
);
assert.deepEqual(rows[0]?.result, { processed: 3 });

// The cleanup guard must refer to the outer row, not to its own subquery alias.
const guard = and(eq(schema.jobResults.status, "processing"), jobHasNoFinalResult);
assert.ok(guard);
const { sql: guardSql } = dialect.sqlToQuery(guard);
assert.match(guardSql, /done\.job_id = "job_results"\."job_id"/);
assert.match(guardSql, /done\.id <> "job_results"\."id"/);
