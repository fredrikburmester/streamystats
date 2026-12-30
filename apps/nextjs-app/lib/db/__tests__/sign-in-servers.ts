import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { closeConnection, db, servers } from "@streamystats/database";
import { eq } from "drizzle-orm";
import type { SignInServer } from "@/lib/types";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";

mock.module("server-only", () => ({}));
const session = await import("@/lib/session");
mock.module("@/lib/session", () => ({
  ...session,
  getSession: async () => ({ isAdmin: true }),
}));
const { GET } = await import("@/app/api/servers/route");
const { createServer } = await import("@/lib/server");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;
const originalJobServerUrl = process.env.JOB_SERVER_URL;
const url = `http://sign-in-servers.invalid/${crypto.randomUUID()}`;
let id: number;

beforeAll(async () => {
  if (!testUrl) throw new Error("Use a dedicated database ending in _test");
  await closeConnection();
  process.env.DATABASE_URL = testUrl;
  await migrateTestDatabase(testUrl);
});

afterAll(async () => {
  await db.delete(servers).where(eq(servers.url, url));
  await closeConnection();
  process.env.DATABASE_URL = originalUrl;
  process.env.JOB_SERVER_URL = originalJobServerUrl;
});

test("a new server is read back once the job server created it", async () => {
  const jobServer = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const { name, apiKey } = await request.json();
      const [created] = await db
        .insert(servers)
        .values({ name, url, apiKey })
        .returning({ id: servers.id, name: servers.name });
      id = created.id;
      return Response.json({
        success: true,
        server: created,
        syncJobId: "job",
      });
    },
  });
  process.env.JOB_SERVER_URL = `http://localhost:${jobServer.port}`;

  const result = await createServer({
    name: "Fixture",
    url,
    apiKey: "fixture",
  });
  await jobServer.stop(true);

  expect(result).toMatchObject({
    success: true,
    syncJobId: "job",
    server: { id, name: "Fixture", url, hasChatApiKey: false },
  });
});

test("the server list holds what the sign-in page shows", async () => {
  const list: SignInServer[] = await (await GET()).json();
  expect(list.filter((server) => server.url === url)).toEqual([
    { id, name: "Fixture", url },
  ]);
});
