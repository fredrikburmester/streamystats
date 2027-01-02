import { mock } from "bun:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "test-only-secret";

const id = "f27caa37e5142225cceded48f6553502";
const user = { id: "alice", name: "Alice", serverId: 1, isAdmin: false };
let servers = [
  {
    id: 1,
    url: "http://jellyfin.invalid",
    internalUrl: "http://10.0.0.2:8096",
  },
  { id: 2, url: "http://other.invalid", internalUrl: null },
];
let requests: string[] = [];

mock.module("server-only", () => ({}));
mock.module("@streamystats/database", () => ({
  getMergedUserTarget: async () => null,
  db: { query: { servers: { findFirst: async () => servers[0] } } },
  items: {},
  servers: {},
  sessions: {},
  users: {},
}));
mock.module("drizzle-orm", () => ({ and: () => null, eq: () => null }));
mock.module("../db/server", () => ({
  getServers: async () => servers,
  getServer: async ({ serverId }: { serverId: number | string }) =>
    servers.find((server) => server.id === Number(serverId)),
}));
mock.module("../session", () => ({ getSession: async () => user }));
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
mock.module("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "token" }) }),
}));
globalThis.fetch = mock(
  async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method} ${input}`);
    return new Response(null, { status: 204 });
  },
);

const { config, proxy } = await import("../../proxy");
const { markItemWatched } = await import("../db/mark-watched");

const sign = (secret: string) =>
  new SignJWT(user)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(secret));
const signedIn = await sign("test-only-secret");

async function load(query: string, token: string | null = signedIn) {
  const response = await proxy(
    new NextRequest(`http://localhost/_next/image?${query}`, {
      headers: token ? { cookie: `streamystats-session=${token}` } : {},
    }),
  );
  return {
    status: response.status,
    passed: response.headers.get("x-middleware-next") === "1",
  };
}
const query = (url: string) => `url=${encodeURIComponent(url)}&w=640&q=75`;
const poster = `/Items/${id}/Images/Primary?tag=abc`;

// The proxy only guards what its matcher hands it.
assert.match("/_next/image", new RegExp(`^${config.matcher[0]}$`));

for (const host of ["http://jellyfin.invalid", "http://10.0.0.2:8096"]) {
  assert.equal((await load(`${query(host + poster)}&dpl=1`)).passed, true);
}

const own = query(`http://10.0.0.2:8096${poster}`);
assert.equal((await load(own, null)).status, 401);
assert.equal((await load(own, await sign("another-secret"))).status, 401);

for (const refused of [
  query(`http://10.0.0.3:8096${poster}`),
  query(`http://other.invalid${poster}`),
  query("http://10.0.0.2:8096/System/Info"),
  query("/api/health"),
  `${own}&${query("http://10.0.0.3/")}`,
  "w=640&q=75",
]) {
  const { status, passed } = await load(refused);
  assert.deepEqual([refused, status, passed], [refused, 400, false]);
}

// A changed address works at once, although servers are cached for a while.
servers = [{ ...servers[0], internalUrl: "http://10.0.0.9:8096" }, servers[1]];
assert.equal((await load(query(`http://10.0.0.9:8096${poster}`))).status, 200);
assert.deepEqual(requests, []);

for (const watched of [true, false]) {
  for (const itemId of [
    "../../Users/Me",
    "../Sessions/Playing",
    "..",
    `${id}/../../System/Restart`,
    `${id}?userId=bob`,
  ]) {
    const result = await markItemWatched(1, itemId, watched);
    assert.equal(result.success, false, itemId);
  }
}
assert.deepEqual(requests, []);

requests = [];
assert.equal((await markItemWatched(1, id, true)).success, true);
assert.equal((await markItemWatched(1, id, false)).success, true);
const path = `http://10.0.0.9:8096/UserPlayedItems/${id}?userId=alice`;
assert.deepEqual(requests, [`POST ${path}`, `DELETE ${path}`]);
