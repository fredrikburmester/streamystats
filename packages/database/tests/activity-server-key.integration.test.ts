import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { migrateTestDatabase } from "./setup";

const url = process.env.STREAMYSTATS_TEST_DATABASE_URL;

describe.skipIf(!url)("upgrade to activities keyed by server", () => {
  if (!url) return;
  // A database of its own, so the upgrade runs on rows from before it.
  const databaseName = `activity_key_${randomUUID().replaceAll("-", "")}_test`;
  const upgradeUrl = new URL(url);
  upgradeUrl.pathname = `/${databaseName}`;
  const admin = postgres(url, { max: 1 });
  const client = postgres(upgradeUrl.toString(), { max: 1 });
  let oldMigrations: string | undefined;

  beforeAll(async () => {
    if (!new URL(url).pathname.endsWith("_test")) {
      throw new Error("Use an isolated database ending in _test.");
    }
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    await client`CREATE EXTENSION IF NOT EXISTS vector`;
    await client`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`;

    oldMigrations = await mkdtemp(join(tmpdir(), "activity-key-migrations-"));
    await cp(
      fileURLToPath(new URL("../drizzle", import.meta.url)),
      oldMigrations,
      { recursive: true },
    );
    const journalPath = join(oldMigrations, "meta/_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8"));
    journal.entries = journal.entries.filter(
      (entry: { idx: number }) => entry.idx < 48,
    );
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(client), { migrationsFolder: oldMigrations });

    await client`INSERT INTO servers (id, name, url, api_key) VALUES
      (1, 'A', 'http://a.invalid', 'fixture'), (2, 'B', 'http://b.invalid', 'fixture')`;
    // Both servers had activities 1 and 2. B's sync came last and took them over.
    await client`INSERT INTO activities (id, server_id, name, type, date, severity) VALUES
      ('1', 2, 'B one', 'SessionStarted', now(), 'Information'),
      ('2', 2, 'B two', 'SessionStarted', now(), 'Information'),
      ('3', 1, 'A three', 'SessionStarted', now(), 'Information'),
      ('4', 1, 'A four', 'SessionStarted', now(), 'Information'),
      ('5', 1, 'A five', 'SessionStarted', now(), 'Information')`;
    await client`INSERT INTO activity_locations (id, activity_id, ip_address) VALUES
      (1, '1', '192.0.2.1'), (2, '2', '192.0.2.2'), (3, '3', '192.0.2.3')`;
    await client`INSERT INTO anomaly_events (id, server_id, activity_id, anomaly_type, severity, details) VALUES
      (1, 1, '1', 'new_country', 'medium', '{"description":"found on A, taken over by B"}'),
      (2, 2, '2', 'new_country', 'medium', '{"description":"found on B"}'),
      (3, 1, '3', 'new_country', 'medium', '{"description":"found on A"}'),
      (4, 1, NULL, 'new_country', 'medium', '{"description":"no activity"}')`;
    await migrateTestDatabase(upgradeUrl.toString());
  }, 60_000);

  afterAll(async () => {
    await client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.end();
    if (oldMigrations) await rm(oldMigrations, { recursive: true, force: true });
  });

  test("keeps every row and gives locations the server of their activity", async () => {
    expect(
      Array.from(
        await client`SELECT server_id, id, name FROM activities ORDER BY id`,
        (row) => `${row.server_id}/${row.id} ${row.name}`,
      ),
    ).toEqual(["2/1 B one", "2/2 B two", "1/3 A three", "1/4 A four", "1/5 A five"]);
    expect(
      Array.from(
        await client`SELECT server_id, activity_id, ip_address FROM activity_locations ORDER BY id`,
        (row) => `${row.server_id}/${row.activity_id} ${row.ip_address}`,
      ),
    ).toEqual(["2/1 192.0.2.1", "2/2 192.0.2.2", "1/3 192.0.2.3"]);
  });

  test("keeps an anomaly on its own server, without a link to another server's activity", async () => {
    expect(
      Array.from(
        await client`SELECT server_id, activity_id FROM anomaly_events ORDER BY id`,
        (row) => [row.server_id, row.activity_id],
      ),
    ).toEqual([
      [1, null],
      [2, "2"],
      [1, "3"],
      [1, null],
    ]);
  });

  test("a new location has to name its server", async () => {
    const [column] = await client`
      SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'activity_locations' AND column_name = 'server_id'`;
    expect({ ...column }).toEqual({ is_nullable: "NO", column_default: null });
  });

  test("the same activity id fits on both servers, and is deleted on one only", async () => {
    await client`INSERT INTO activities (id, server_id, name, type, date, severity)
      VALUES ('3', 2, 'B three', 'SessionStarted', now(), 'Information')`;
    await client`INSERT INTO activity_locations (id, server_id, activity_id, ip_address)
      VALUES (4, 2, '3', '192.0.2.33')`;
    await client`DELETE FROM activities WHERE server_id = 1 AND id = '3'`;
    expect(
      Array.from(
        await client`SELECT ip_address FROM activity_locations WHERE activity_id = '3'`,
        (row) => row.ip_address,
      ),
    ).toEqual(["192.0.2.33"]);
    const [anomaly] =
      await client`SELECT server_id, activity_id FROM anomaly_events WHERE id = 3`;
    expect({ ...anomaly }).toEqual({ server_id: 1, activity_id: null });
  });
});
