import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeConnection, db } from "@streamystats/database";
import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { settleInterruptedJobs } from "../interrupted-jobs";

const url = process.env.DATABASE_URL;
if (!url?.endsWith("_test")) throw new Error("Use an isolated test database");

const schema = `interrupted_${randomUUID().slice(0, 8)}`;
const boss = new PgBoss({
  connectionString: url,
  schema,
  schedule: false,
  supervise: false,
});
await boss.start();

const FULL_SYNC = "jellyfin-full-sync";
const USERS_SYNC = "jellyfin-users-sync";
for (const name of [FULL_SYNC, USERS_SYNC]) await boss.createQueue(name);

/** Sends a job and takes it on, as a worker that is then cut off would. */
const interrupt = async (name: string, retryLimit = 1): Promise<string> => {
  const id = await boss.send(name, { serverId: 1 }, { retryLimit });
  const [job] = await boss.fetch(name);
  assert.ok(id);
  assert.equal(job?.id, id);
  return id;
};
const stateOf = async (id: string): Promise<string | undefined> => {
  const [job] = await db.execute<{ state: string }>(
    sql`SELECT state FROM ${sql.identifier(schema)}.job WHERE id = ${id}`
  );
  return job?.state;
};

try {
  const fullSync = await interrupt(FULL_SYNC);
  const usersSync = await interrupt(USERS_SYNC);
  const lastTry = await interrupt(USERS_SYNC, 0);
  const waiting = await boss.send(FULL_SYNC, { serverId: 1 });
  assert.ok(waiting);
  await settleInterruptedJobs({ boss, replacedJobs: [FULL_SYNC], schema });
  assert.equal(await stateOf(fullSync), "cancelled");
  assert.equal(await stateOf(usersSync), "retry");
  assert.equal(await stateOf(lastTry), "failed");
  assert.equal(await stateOf(waiting), "created");
  await boss.cancel(FULL_SYNC, waiting);

  // Without a full sync at startup, nothing else would finish the old one
  const onlyFullSync = await interrupt(FULL_SYNC);
  await settleInterruptedJobs({ boss, replacedJobs: [], schema });
  assert.equal(await stateOf(onlyFullSync), "retry");
} finally {
  await boss.stop({ graceful: false });
  await db.execute(sql`DROP SCHEMA IF EXISTS ${sql.identifier(schema)} CASCADE`);
  await closeConnection();
}

console.log("interrupted jobs passed");
