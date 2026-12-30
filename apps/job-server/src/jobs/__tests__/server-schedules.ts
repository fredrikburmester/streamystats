import { mock } from "bun:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeConnection, db, servers } from "@streamystats/database";
import { eq, inArray, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";

// Real pg-boss tables in a schema of their own, without workers, so that nothing
// tries to sync the fixture servers.
const url = process.env.DATABASE_URL;
if (!url?.endsWith("_test")) throw new Error("Use an isolated test database");
await migrateTestDatabase(url);
const bossSchema = `schedules_${randomUUID().slice(0, 8)}`;
const boss = new PgBoss({
  connectionString: url,
  schema: bossSchema,
  schedule: false,
  supervise: false,
});
await boss.start();

const queue = await import("../queue");
mock.module("../queue", () => ({ ...queue, getJobQueue: async () => boss }));
const { activityScheduler } = await import("../scheduler");
const { addServerJob } = await import("../server-jobs");
const { default: serverRoutes } = await import("../../routes/jobs/servers");
const { default: schedulerRoutes } = await import("../../routes/jobs/scheduler");
const { JELLYFIN_JOB_NAMES } = await import("../../jellyfin/workers");
const { GEOLOCATION_JOB_NAMES } = await import("../geolocation-jobs");

for (const name of [
  "generate-item-embeddings",
  "scheduler-maintenance",
  "backfill-jellyfin-ids",
  ...Object.values(JELLYFIN_JOB_NAMES),
  ...Object.values(GEOLOCATION_JOB_NAMES),
]) {
  await boss.createQueue(name);
}

const jellyfin = Bun.serve({
  port: 0,
  fetch: () => Response.json({ Id: "jellyfin", ServerName: "Fixture" }),
});
const serverUrl = () => `http://localhost:${jellyfin.port}/${randomUUID()}`;
const createdIds: number[] = [];

const createServer = async (): Promise<number> => {
  const url = serverUrl();
  const response = await serverRoutes.request("/create-server", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Fixture", url, apiKey: "fixture" }),
  });
  assert.equal(response.status, 201, await response.text());
  const [created] = await db
    .select({ id: servers.id })
    .from(servers)
    .where(eq(servers.url, url));
  createdIds.push(created.id);
  return created.id;
};
const scheduledJobs = async (serverId: number): Promise<string[]> =>
  (await boss.getSchedules())
    .filter(({ key }) => key.startsWith(`server-${serverId}-`))
    .map(({ key }) => key.slice(`server-${serverId}-`.length))
    .sort();
const recurring = [
  "activity-sync",
  "embeddings-sync",
  "fingerprint-sync",
  "full-sync",
  "geolocation-sync",
  "people-sync",
  "recent-items-sync",
  "user-sync",
];

try {
  // Both ways of creating a server
  const first = await createServer();
  assert.deepEqual(await scheduledJobs(first), recurring, "scheduled by setup");

  const { server: second } = await addServerJob({
    id: randomUUID(),
    name: "add-server",
    data: { name: "Fixture", serverUrl: serverUrl(), apiKey: "fixture" },
    expireInSeconds: 60,
    heartbeatSeconds: null,
    retryCount: 0,
    signal: new AbortController().signal,
  });
  createdIds.push(second.id);
  assert.deepEqual(await scheduledJobs(second.id), recurring, "scheduled by the job");

  // A failure to schedule is logged and leaves the creation alone
  const errors: unknown[][] = [];
  const { schedule } = boss;
  const { error: logError } = console;
  boss.schedule = async () => {
    throw new Error("injected schedule failure");
  };
  console.error = (...args: unknown[]) => errors.push(args);
  const unscheduled = await createServer();
  boss.schedule = schedule;
  console.error = logError;
  assert.deepEqual(await scheduledJobs(unscheduled), []);
  assert.equal(errors.length, recurring.length);
  assert.match(String(errors[0]), /injected schedule failure/);

  // Deleting a server takes its schedules along, and no others
  await boss.schedule("scheduler-maintenance", "* * * * *", {}, { key: "global" });
  await boss.schedule(JELLYFIN_JOB_NAMES.USERS_SYNC, "* * * * *", {}, { key: `server-${first}` });
  await db.delete(servers).where(eq(servers.id, first));
  const response = await schedulerRoutes.request("/scheduler/remove-orphaned-schedules", {
    method: "POST",
  });
  assert.deepEqual(await response.json(), {
    success: true,
    removedCount: recurring.length + 1,
  });
  const left = (await boss.getSchedules()).map(({ key }) => key);
  assert.ok(!left.some((key) => key.startsWith(`server-${first}`)));
  assert.deepEqual(await scheduledJobs(second.id), recurring);
  assert.ok(left.includes("global"));

  // Deleted while the job server was down: the next start cleans up
  await db.delete(servers).where(eq(servers.id, second.id));
  process.env.SKIP_STARTUP_FULL_SYNC = "true";
  await activityScheduler.start();
  assert.deepEqual(await scheduledJobs(second.id), []);
  assert.deepEqual(await scheduledJobs(unscheduled), recurring, "scheduled by the start");

  console.log("server schedules passed");
} finally {
  jellyfin.stop(true);
  if (createdIds.length > 0) {
    await db.delete(servers).where(inArray(servers.id, createdIds));
  }
  await boss.stop({ graceful: false });
  await db.execute(sql`DROP SCHEMA IF EXISTS ${sql.identifier(bossSchema)} CASCADE`);
  await closeConnection();
}
