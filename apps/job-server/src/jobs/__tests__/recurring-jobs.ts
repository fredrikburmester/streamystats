import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeConnection, db } from "@streamystats/database";
import { sql } from "drizzle-orm";
import { type Job, PgBoss } from "pg-boss";
import { closeJobQueue, getJobQueue } from "../queue";
import { dropStaleRecurringJobs, withoutRepeats } from "../recurring-jobs";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";

const url = process.env.DATABASE_URL;
if (!url?.endsWith("_test")) throw new Error("Use an isolated test database");
await migrateTestDatabase(url);

const schema = `recurring_${randomUUID().slice(0, 8)}`;
const boss = new PgBoss({ connectionString: url, schema, schedule: false, supervise: false });
await boss.start();

const FULL_SYNC = "jellyfin-full-sync";
const RECENT_ITEMS = "jellyfin-recent-items-sync";
for (const name of [FULL_SYNC, RECENT_ITEMS]) await boss.createQueue(name);
const recentItems = { serverId: 1, options: { itemOptions: { recentItemsLimit: 100 } } };
await boss.schedule(RECENT_ITEMS, "*/5 * * * *", recentItems, { key: "server-1-recent-items-sync" });

const send = async (target: PgBoss, name: string, data: object, singletonKey?: string) => {
  const id = await target.send(name, data, { singletonKey });
  assert.ok(id);
  return id;
};
const left = async (jobSchema: string, ids: string[]): Promise<string[]> => {
  const rows = await db.execute<{ id: string }>(
    sql`SELECT id::text AS id FROM ${sql.identifier(jobSchema)}.job WHERE id::text IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`
  );
  return ids.filter((id) => rows.some((row) => row.id === id));
};
const waitFor = async (isDone: () => boolean) => {
  const deadline = Date.now() + 15_000;
  while (!isDone() && Date.now() < deadline) await Bun.sleep(50);
  assert.ok(isDone(), "timed out");
};

try {
  // What an upgrade or a long stop leaves behind
  const running = await send(boss, RECENT_ITEMS, recentItems, "server-1-recent-items-sync");
  await boss.fetch(RECENT_ITEMS);
  const keyed: string[] = [];
  const withoutKey: string[] = [];
  for (let i = 0; i < 4; i++) {
    keyed.push(await send(boss, RECENT_ITEMS, recentItems, "server-1-recent-items-sync"));
    withoutKey.push(await send(boss, RECENT_ITEMS, recentItems));
  }
  const otherServer = await send(boss, RECENT_ITEMS, { ...recentItems, serverId: 2 }, "server-2-recent-items-sync");
  const byHand = [];
  for (let i = 0; i < 2; i++) {
    byHand.push(await send(boss, RECENT_ITEMS, { serverId: 1, options: { itemOptions: { recentItemsLimit: 7 } } }));
  }
  const nightly = await send(boss, FULL_SYNC, { serverId: 1, options: {} }, "server-1-full-sync");
  const fullByHand = await send(boss, FULL_SYNC, { serverId: 1, options: {} });
  await dropStaleRecurringJobs({ boss, replacedJobs: [], schema });
  assert.deepEqual(await left(schema, keyed), keyed.slice(-1), "the newest stays");
  assert.deepEqual(await left(schema, withoutKey), withoutKey.slice(-1), "one from before keys stays");
  const kept = [running, otherServer, ...byHand, nightly, fullByHand];
  assert.deepEqual(await left(schema, kept), kept);

  await dropStaleRecurringJobs({ boss, replacedJobs: [FULL_SYNC], schema });
  assert.deepEqual(await left(schema, [nightly, fullByHand]), [fullByHand], "startup sends the nightly one");

  // A sync slower than its schedule: one run for all that wait behind it
  const ran: string[] = [];
  const repeats = [
    await send(boss, FULL_SYNC, { serverId: 1 }, "server-1-full-sync"),
    await send(boss, FULL_SYNC, { serverId: 1 }, "server-1-full-sync"),
    await send(boss, FULL_SYNC, { serverId: 1 }, "server-1-full-sync"),
    await send(boss, FULL_SYNC, { serverId: 2 }, "server-2-full-sync"),
  ];
  await boss.work(
    FULL_SYNC,
    { batchSize: 1, pollingIntervalSeconds: 0.5, includeMetadata: true },
    withoutRepeats({ boss, schema, handler: async (job: Job<object>) => void ran.push(job.id) })
  );
  await waitFor(() => ran.includes(repeats[3]));
  assert.deepEqual(ran, [fullByHand, repeats[0], repeats[3]]);

  // The job server itself clears the backlog as it starts
  const appBoss = new PgBoss({ connectionString: url, schedule: false, supervise: false });
  await appBoss.start();
  await appBoss.createQueue(RECENT_ITEMS);
  const data = { ...recentItems, serverId: 2_000_000_000 };
  const backlog: string[] = [];
  for (let i = 0; i < 5; i++) {
    backlog.push(await send(appBoss, RECENT_ITEMS, data, "server-2000000000-recent-items-sync"));
  }
  await appBoss.stop({ graceful: false });
  await getJobQueue();
  assert.equal((await left("pgboss", backlog)).length, 1, "cleared at startup");

  console.log("recurring jobs passed");
} finally {
  await closeJobQueue();
  await boss.stop({ graceful: false });
  await db.execute(sql`DROP SCHEMA IF EXISTS ${sql.identifier(schema)} CASCADE`);
  await db.execute(sql`DELETE FROM pgboss.job WHERE singleton_key LIKE 'server-2000000000-%'`);
  await closeConnection();
}
