import { mock } from "bun:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { closeConnection, db, servers } from "@streamystats/database";
import { eq } from "drizzle-orm";
import { migrateTestDatabase } from "../../../../../../packages/database/tests/setup";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl?.endsWith("_test")) throw new Error("Use an isolated test database");
await migrateTestDatabase(databaseUrl);

// No worker may pick up the first sync of the fixture server
const queue = await import("../../../jobs/queue");
mock.module("../../../jobs/queue", () => ({
  ...queue,
  getJobQueue: async () => ({
    send: async () => "job",
    schedule: async () => {},
    unschedule: async () => {},
  }),
}));
const { default: serverRoutes } = await import("../servers");

const jellyfin = Bun.serve({
  port: 0,
  fetch: () => Response.json({ Id: "jellyfin", ServerName: "Fixture" }),
});
const url = `http://localhost:${jellyfin.port}/${randomUUID()}`;

try {
  const response = await serverRoutes.request("/create-server", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Fixture", url, apiKey: "fixture" }),
  });
  assert.equal(response.status, 201);

  const [created] = await db.select().from(servers).where(eq(servers.url, url));
  assert.deepEqual(await response.json(), {
    success: true,
    server: { id: created.id, name: "Fixture" },
    syncJobId: "job",
    message: "Server created successfully. Sync has been started.",
  });
} finally {
  await jellyfin.stop(true);
  await db.delete(servers).where(eq(servers.url, url));
  await closeConnection();
}
