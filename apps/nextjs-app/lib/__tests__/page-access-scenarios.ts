import { mock } from "bun:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "test-only-secret";

const server = {
  id: 1,
  name: "Jellyfin",
  url: "http://jellyfin.invalid",
  internalUrl: null,
};
let session: { id: string; serverId: number; isAdmin: boolean } | null = null;

mock.module("server-only", () => ({}));
mock.module("@streamystats/database", () => ({
  getMergedUserTarget: async () => null,
}));
mock.module("../db/server", () => ({
  getServers: async () => [server],
  getServer: async () => server,
}));
mock.module("../session", () => ({ getSession: async () => session }));
mock.module("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));
// The fake Jellyfin takes a user's ID as their token.
globalThis.fetch = mock(
  async (_input: string | URL | Request, init?: RequestInit) => {
    const sent = new Headers(init?.headers).get("authorization") ?? "";
    const id = sent.match(/Token="([^"]+)"/)?.[1];
    return Response.json({ Id: id, Policy: { IsDisabled: false } });
  },
);

const { proxy } = await import("../../proxy");
const { requirePageAdmin, requirePageSelfOrAdmin } = await import(
  "../page-auth"
);

async function open(path: string, user: { id: string; isAdmin: boolean }) {
  const token = await new SignJWT({ ...user, name: user.id, serverId: 1 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode("test-only-secret"));
  const response = await proxy(
    new NextRequest(`http://localhost/servers/1/${path}`, {
      headers: {
        cookie: `streamystats-session=${token}; streamystats-token=${user.id}`,
      },
    }),
  );
  if (response.headers.get("x-middleware-next") === "1") return "open";
  return new URL(response.headers.get("location") ?? "", "http://localhost")
    .pathname;
}

const alice = { id: "alice", isAdmin: false };
const admin = { id: "admin", isAdmin: true };

const refused = [
  "users",
  "users/bob",
  "users/bob/fingerprint",
  "users/bob/security",
  "users/alice/security",
  "activities",
  "history",
  "settings/general",
  "dashboard/security",
  "dashboard/security/map",
  "dashboard/security/anomalies",
];
for (const path of refused) {
  assert.equal(await open(path, alice), "/not-found", path);
  assert.equal(await open(path, admin), "open", path);
}
for (const path of ["dashboard", "users/alice", "users/alice/fingerprint"]) {
  assert.equal(await open(path, alice), "open", path);
}

// The pages' own checks hold without the proxy.
const notFound = /redirect \/not-found/;
const bob = { serverId: 1, userId: "bob" };

for (const visitor of [
  null,
  { ...alice, serverId: 1 },
  { ...admin, serverId: 2 },
]) {
  session = visitor;
  await assert.rejects(requirePageAdmin(1), notFound);
  await assert.rejects(requirePageSelfOrAdmin(bob), notFound);
}
session = { ...alice, serverId: 1 };
await requirePageSelfOrAdmin({ serverId: 1, userId: "alice" });
session = { ...admin, serverId: 1 };
await requirePageAdmin(1);
await requirePageSelfOrAdmin(bob);
