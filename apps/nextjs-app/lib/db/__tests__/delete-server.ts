import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { closeConnection, db, servers } from "@streamystats/database";
import { eq } from "drizzle-orm";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";

mock.module("server-only", () => ({}));
const { deleteServer } = await import("../server");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;
const originalJobServerUrl = process.env.JOB_SERVER_URL;

beforeAll(async () => {
  if (!testUrl) throw new Error("Use a dedicated database ending in _test");
  await closeConnection();
  process.env.DATABASE_URL = testUrl;
  await migrateTestDatabase(testUrl);
});

afterAll(async () => {
  await closeConnection();
  process.env.DATABASE_URL = originalUrl;
  process.env.JOB_SERVER_URL = originalJobServerUrl;
});

const createServer = async (): Promise<number> => {
  const [server] = await db
    .insert(servers)
    .values({
      name: "Fixture",
      url: `http://delete-server.invalid/${crypto.randomUUID()}`,
      apiKey: "fixture",
    })
    .returning({ id: servers.id });
  if (!server) throw new Error("Missing server");
  return server.id;
};

const isStored = async (serverId: number): Promise<boolean> =>
  (await db.select().from(servers).where(eq(servers.id, serverId))).length > 0;

test("the job server is told once the server is gone", async () => {
  const serverId = await createServer();
  const calls: { path: string; isStored: boolean }[] = [];
  const jobServer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      calls.push({
        path: new URL(request.url).pathname,
        isStored: await isStored(serverId),
      });
      return Response.json({ success: true });
    },
  });
  process.env.JOB_SERVER_URL = `http://localhost:${jobServer.port}`;

  const result = await deleteServer({ serverId });
  await jobServer.stop(true);

  expect(result.success).toBe(true);
  expect(calls).toEqual([
    { path: "/api/jobs/cancel-all-for-server", isStored: true },
    { path: "/api/jobs/scheduler/remove-orphaned-schedules", isStored: false },
  ]);
});

test("a server is deleted while the job server is down", async () => {
  const serverId = await createServer();
  process.env.JOB_SERVER_URL = "http://localhost:1";

  expect((await deleteServer({ serverId })).success).toBe(true);
  expect(await isStored(serverId)).toBe(false);
});
