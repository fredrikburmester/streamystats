import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));
mock.module("../db/server", () => ({
  getServers: async () => [],
  getServer: async () => ({ id: 1 }),
  getSignInServers: async () => [],
}));
mock.module("../api-auth", () => ({ requireAdmin: async () => ({}) }));
mock.module("../session", () => ({ getSession: async () => null }));
const { createServer } = await import("../server");
const { POST } = await import("../../app/api/servers/route");

const received: unknown[] = [];
const jobServer = Bun.serve({
  port: 0,
  fetch: async (request) => {
    received.push(await request.json());
    return Response.json({ success: true, server: { id: 1 } }, { status: 201 });
  },
});
process.env.JOB_SERVER_URL = `http://localhost:${jobServer.port}`;

const external = {
  name: "jellyfin.example.com",
  url: "https://jellyfin.example.com",
  apiKey: "fixture",
};
const both = { ...external, internalUrl: "http://jellyfin:8096" };

// The internal URL may be the only one the job server can reach
assert.equal((await createServer(both)).success, true);
assert.equal((await createServer(external)).success, true);
assert.deepEqual(received, [both, external]);

// Refused before the job server hears of it, as url is
for (const internalUrl of ["", `http://${"a".repeat(1000)}`]) {
  assert.equal((await createServer({ ...both, internalUrl })).success, false);
}
assert.equal(received.length, 2);

// The API route checks the key at the internal URL too
const checkedKeys: (string | null)[] = [];
const jellyfin = Bun.serve({
  port: 0,
  fetch: (request) => {
    checkedKeys.push(request.headers.get("authorization"));
    return Response.json({ Policy: { IsAdministrator: true } });
  },
});
const internalOnly = {
  ...external,
  url: "http://localhost:1",
  internalUrl: `http://localhost:${jellyfin.port}`,
};
const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/servers", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
assert.equal((await post(internalOnly)).status, 201);
assert.deepEqual(received[2], internalOnly);
assert.equal(checkedKeys.length, 1);
assert.match(checkedKeys[0] ?? "", /fixture/);

// An empty internal URL counts as none, and a refused server isn't a 201
const reachable = { ...external, url: internalOnly.internalUrl };
assert.equal((await post({ ...reachable, internalUrl: "" })).status, 201);
assert.deepEqual(received[3], reachable);
assert.equal((await post({ ...reachable, name: "a".repeat(201) })).status, 400);
assert.equal(received.length, 4);

await jellyfin.stop(true);
await jobServer.stop(true);
