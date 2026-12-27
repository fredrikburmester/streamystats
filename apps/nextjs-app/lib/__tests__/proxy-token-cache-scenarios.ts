import { mock } from "bun:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "test-only-secret";

const userId = "user-1";
const server = {
  id: 1,
  name: "Jellyfin",
  url: "http://public.invalid",
  internalUrl: "http://jellyfin.invalid",
};
// Tokens the fake Jellyfin still accepts; any other gets 401.
const liveTokens = new Set(["live"]);
let jellyfinCalls = 0;

mock.module("server-only", () => ({}));
mock.module("@streamystats/database", () => ({
  getMergedUserTarget: async () => null,
}));
mock.module("../db/server", () => ({
  getServers: async () => [server],
  getServer: async () => server,
}));
globalThis.fetch = mock(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.host, "jellyfin.invalid");
    assert.equal(url.pathname, "/Users/Me");
    jellyfinCalls++;
    const sent = new Headers(init?.headers).get("authorization") ?? "";
    const live = [...liveTokens].some((t) => sent.includes(`Token="${t}"`));
    if (!live) return new Response(null, { status: 401 });
    return Response.json({ Id: userId, Policy: { IsDisabled: false } });
  },
);
console.warn = () => {};
console.error = () => {};

const { proxy } = await import("../../proxy");

const session = await new SignJWT({
  id: userId,
  name: "user",
  serverId: server.id,
  isAdmin: false,
})
  .setProtectedHeader({ alg: "HS256" })
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(new TextEncoder().encode("test-only-secret"));

function request(token: string, prefetch: boolean) {
  const headers = new Headers({
    cookie: `streamystats-session=${session}; streamystats-token=${token}`,
  });
  if (prefetch) headers.set("purpose", "prefetch");
  return new NextRequest("http://localhost/servers/1/dashboard", { headers });
}

function isLoginRedirect(response: Response) {
  return (
    response.status === 307 &&
    (response.headers.get("location") ?? "").endsWith("/servers/1/login")
  );
}

// A prefetch with a token missing from the cache is checked against Jellyfin.
let response = await proxy(request("dead", true));
assert.ok(isLoginRedirect(response), "uncached prefetch must be checked");
assert.equal(jellyfinCalls, 1);

// A live token passes on a page load, and the following prefetch reuses the cache.
response = await proxy(request("live", false));
assert.equal(response.headers.get("x-middleware-next"), "1");
assert.equal(jellyfinCalls, 2);
response = await proxy(request("live", true));
assert.equal(response.headers.get("x-middleware-next"), "1");
assert.equal(jellyfinCalls, 2);

// A prefetch with a live token and nothing cached is checked once and passes.
liveTokens.add("other");
response = await proxy(request("other", true));
assert.equal(response.headers.get("x-middleware-next"), "1");
assert.equal(jellyfinCalls, 3);

// A signed-in user can call server actions, but not cached query functions,
// neither by header nor with the ID inside a form post.
const actionId = "003537be8f56cc1082be789bc1ac046fe99c5e22";
function post(headers: Record<string, string>) {
  return new NextRequest("http://localhost/servers/1/dashboard", {
    method: "POST",
    headers: {
      cookie: `streamystats-session=${session}; streamystats-token=live`,
      ...headers,
    },
  });
}
response = await proxy(post({ "next-action": `40${actionId}` }));
assert.equal(response.headers.get("x-middleware-next"), "1");
response = await proxy(post({ "next-action": `c0${actionId}` }));
assert.equal(response.status, 403);
response = await proxy(
  post({ "content-type": "multipart/form-data; boundary=x" }),
);
assert.equal(response.status, 403);
