import { mock } from "bun:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "test-only-secret";

const server = { id: 1, name: "Jellyfin", url: "http://jellyfin.invalid" };

mock.module("server-only", () => ({}));
mock.module("@streamystats/database", () => ({
  getMergedUserTarget: async () => null,
}));
mock.module("../db/server", () => ({
  getServers: async () => [server],
  getServer: async () => server,
}));
// Node, which runs the production server, reports a refused connection or a
// failed DNS lookup like this, with the code only on the cause.
globalThis.fetch = mock(async () => {
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
});
console.warn = () => {};

const { proxy } = await import("../../proxy");

const session = await new SignJWT({
  id: "user-1",
  name: "user",
  serverId: server.id,
  isAdmin: false,
})
  .setProtectedHeader({ alg: "HS256" })
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(new TextEncoder().encode("test-only-secret"));

const response = await proxy(
  new NextRequest("http://localhost/servers/1/dashboard", {
    headers: {
      cookie: `streamystats-session=${session}; streamystats-token=live`,
    },
  }),
);

assert.equal(
  response.headers.get("location"),
  "http://localhost/servers/1/reconnect",
);
assert.equal(response.headers.get("set-cookie"), null);
