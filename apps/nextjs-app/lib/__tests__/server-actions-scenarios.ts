import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { SessionUser } from "../session";

const user: SessionUser = {
  id: "user",
  name: "User",
  serverId: 1,
  isAdmin: false,
};
const admin: SessionUser = { ...user, id: "admin", isAdmin: true };
let session: SessionUser | null = null;
let calls: unknown[][] = [];
const record =
  (name: string, result: unknown = []) =>
  async (...args: unknown[]) => {
    calls.push([name, ...args]);
    return result;
  };

mock.module("server-only", () => ({}));
mock.module("../session", () => ({
  getSession: async () => session,
  destroySession: async () => {},
}));
mock.module("../db/locations", () => ({
  resolveAnomaly: record("resolveAnomaly", true),
  unresolveAnomaly: record("unresolveAnomaly", true),
  resolveAnomaliesByIds: record("resolveAnomaliesByIds", 1),
  resolveAllAnomalies: record("resolveAllAnomalies", 1),
  triggerGeolocationBackfill: record("triggerGeolocationBackfill"),
}));
mock.module("../db/users", () => ({
  getUserById: async ({ userId }: { userId: string }) => ({
    id: userId,
    name: `name-${userId}`,
  }),
}));
mock.module("../db/similar-statistics", () => ({
  getSimilarStatistics: record("movies"),
  hideRecommendation: record("hide"),
}));
mock.module("../db/similar-series-statistics", () => ({
  getSimilarSeries: record("series"),
  hideSeriesRecommendation: record("hideSeries"),
}));
mock.module("../db/seasonal-recommendations", () => ({
  getSeasonalRecommendations: record("seasonal", null),
}));

const security = await import("../security-actions");
const recommendations = await import("../recommendation-actions");
const users = await import("../user-actions");

const securityCalls = [
  (id: number) => security.resolveAnomalyAction(id, 5),
  (id: number) => security.unresolveAnomalyAction(id, 5),
  (id: number) => security.resolveAnomaliesByIdsAction(id, [5]),
  (id: number) => security.resolveAllAnomaliesAction(id, {}),
  (id: number) => security.triggerGeolocationBackfillAction(id),
];

for (const call of securityCalls) {
  for (const caller of [null, user]) {
    session = caller;
    await assert.rejects(call(1));
  }
  session = admin;
  // Another server, and values that only look like this one once coerced.
  for (const id of [2, undefined, null, [1], "1e0", Number.NaN]) {
    await assert.rejects(call(id as number));
  }
}
assert.deepEqual(calls, []);

for (const call of securityCalls) await call(1);
assert.equal(calls.length, securityCalls.length);

// Extra arguments naming someone else are ignored.
calls = [];
session = user;
const forged = {
  serverId: 1,
  offset: 20,
  userId: "admin",
  viewerUserId: undefined,
};
await recommendations.getMovieRecommendationsAction(forged);
await recommendations.getSeriesRecommendationsAction(forged);
await recommendations.getSeasonalRecommendationsAction(forged);
assert.deepEqual(calls, [
  ["movies", { serverId: 1, userId: "user", viewerUserId: "user", offset: 20 }],
  ["series", { serverId: 1, userId: "user", viewerUserId: "user", offset: 20 }],
  ["seasonal", { serverId: 1, viewerUserId: "user", offset: 20 }],
]);
await assert.rejects(
  recommendations.getMovieRecommendationsAction({ serverId: 2, offset: 0 }),
);

const nameOf = (userId: string) =>
  users.getUserNameAction({ userId, serverId: "1" });
assert.equal(await nameOf("user"), "name-user");
assert.equal(await nameOf("admin"), null);
session = admin;
assert.equal(await nameOf("user"), "name-user");
session = null;
await assert.rejects(nameOf("user"));
assert.equal(await users.getCurrentUserAction(), null);
