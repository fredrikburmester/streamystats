import { mock, setSystemTime } from "bun:test";
import assert from "node:assert/strict";
import type { NewActiveSession, NewSession } from "@streamystats/database";
import * as schema from "@streamystats/database/schema";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { JellyfinSession } from "../../jellyfin/types";

// Runs the real start, poll and stop against stored rows that outlive the poller.
const dialect = new PgDialect();
const server = { id: 1, url: "http://jellyfin.invalid", apiKey: "test-only" };
const stored = new Map<string, NewActiveSession>();
let saved: NewSession[] = [];
let playing: JellyfinSession[] = [];
let areSavesFailing = false;
let failedSaves = 0;
let isStoreDown = false;
let isPollingEnabled = true;

const rowsOf = (table: unknown): unknown[] => {
  if (table === schema.servers) return [server];
  if (table === schema.serverJobConfigurations) return [{ enabled: isPollingEnabled }];
  if (table === schema.users) return [{ id: "viewer" }];
  if (table === schema.items) return [{ id: "movie" }];
  return [];
};

const database = {
  execute: async () => [],
  select: () => ({
    from: (table: unknown) => {
      if (table === schema.activeSessions) {
        if (isStoreDown) return Promise.reject(new Error("store is down"));
        return Promise.resolve(Array.from(stored.values()));
      }
      return Object.assign(Promise.resolve(rowsOf(table)), {
        where: () => ({ limit: async () => rowsOf(table) }),
      });
    },
  }),
  insert: (table: unknown) => ({
    values: (values: NewSession | NewActiveSession[]) => ({
      onConflictDoUpdate: async () => {
        assert.ok(table === schema.activeSessions && Array.isArray(values));
        for (const row of values) {
          stored.set(row.sessionKey, JSON.parse(JSON.stringify(row)));
        }
      },
      onConflictDoNothing: () => ({
        returning: async () => {
          assert.ok(!Array.isArray(values));
          if (areSavesFailing) {
            failedSaves++;
            throw new Error("save failed");
          }
          if (saved.some((play) => play.id === values.id)) return [];
          saved.push(values);
          return [{ id: values.id }];
        },
      }),
    }),
  }),
  delete: () => ({
    where: async (condition: SQL) => {
      const { params } = dialect.sqlToQuery(condition);
      for (const key of stored.keys()) if (!params.includes(key)) stored.delete(key);
    },
  }),
};
mock.module("@streamystats/database", () => ({
  ...schema,
  db: {
    transaction: async (fn: (tx: typeof database) => Promise<unknown>) => fn(database),
    ...database,
  },
}));
mock.module("../../jellyfin/client", () => ({
  JellyfinClient: { fromServer: () => ({ getSessions: async () => playing }) },
}));
const { SessionPoller } = await import("../session-poller");

const start = new Date("2026-01-01T20:00:00.000Z").getTime();
const session = (second: number, overrides: Partial<JellyfinSession> = {}): JellyfinSession => ({
  Id: "device-1",
  UserId: "viewer",
  NowPlayingItem: { Id: "movie", Type: "Movie", RunTimeTicks: 72_000_000_000 },
  PlayState: { PositionTicks: second * 10_000_000 },
  LastPlaybackCheckIn: new Date(start + second * 1000).toISOString(),
  ...overrides,
});

type Poller = InstanceType<typeof SessionPoller>;
const tick = async (poller: Poller, second: number, sessions: JellyfinSession[]) => {
  setSystemTime(new Date(start + second * 1000));
  playing = sessions;
  await Reflect.apply(Reflect.get(poller, "tick"), poller, []);
};
const startAt = async (second: number, sessions: JellyfinSession[]) => {
  setSystemTime(new Date(start + second * 1000));
  playing = sessions;
  const poller = new SessionPoller();
  await poller.start();
  return poller;
};
const plays = () =>
  saved.map((play) => ({
    seconds: play.playDuration,
    from: ((play.startTime?.getTime() ?? 0) - start) / 1000,
    to: ((play.endTime?.getTime() ?? 0) - start) / 1000,
  }));
const reset = () => {
  stored.clear();
  saved = [];
  areSavesFailing = false;
  failedSaves = 0;
  isStoreDown = false;
  isPollingEnabled = true;
};

{
  // An update of the job server during a play: 20 s without polls
  reset();
  let poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  await poller.stop();
  assert.deepEqual(plays(), [], "a stop saves nothing");
  assert.equal(stored.size, 1);

  poller = await startAt(80, [session(80)]);
  for (let second = 85; second <= 120; second += 5) await tick(poller, second, [session(second)]);
  for (let second = 125; second <= 155; second += 5) await tick(poller, second, []);
  await poller.stop();
  assert.deepEqual(plays(), [{ seconds: 125, from: 0, to: 125 }], "one play across a restart");
  assert.equal(stored.size, 0);
}

{
  // The play ended while the job server was down
  reset();
  let poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  await poller.stop();
  poller = await startAt(3600, []);
  for (let second = 3605; second <= 3630; second += 5) await tick(poller, second, []);
  await poller.stop();
  assert.deepEqual(plays(), [{ seconds: 65, from: 0, to: 65 }], "ends when it was last seen");
}

{
  // The stored plays can't be read at the start, and must not be overwritten
  reset();
  let poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  await poller.stop();
  isStoreDown = true;
  poller = await startAt(65, [session(65)]);
  assert.equal(stored.size, 1);
  isStoreDown = false;
  await tick(poller, 70, [session(70)]);
  for (let second = 75; second <= 105; second += 5) await tick(poller, second, []);
  await poller.stop();
  assert.deepEqual(plays(), [{ seconds: 75, from: 0, to: 75 }], "loads once it can");
}

{
  // A save fails while the device goes on to the next play, then a restart
  reset();
  const next = (second: number) =>
    session(second, {
      NowPlayingItem: { Id: "next", Type: "Movie", RunTimeTicks: 72_000_000_000 },
    });
  let poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  areSavesFailing = true;
  for (let second = 65; second <= 100; second += 5) await tick(poller, second, [next(second)]);
  assert.deepEqual(plays(), []);
  assert.equal(poller.getActiveSessions(1).length, 1, "an ended play is not active");
  assert.equal(poller.getStatus().totalTrackedSessions, 1);
  await poller.stop();
  assert.equal(stored.size, 2);

  areSavesFailing = false;
  poller = await startAt(200, [next(200)]);
  assert.deepEqual(plays(), [{ seconds: 65, from: 0, to: 65 }], "saved after the restart");
  for (let second = 205; second <= 235; second += 5) await tick(poller, second, []);
  await poller.stop();
  assert.deepEqual(plays()[1], { seconds: 140, from: 65, to: 205 });
  assert.equal(saved.length, 2);
  assert.equal(stored.size, 0);
}

{
  // A save that never works is given up on instead of being tried for good
  reset();
  const poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  areSavesFailing = true;
  for (let second = 65; second <= 95; second += 5) await tick(poller, second, []);
  assert.equal(stored.size, 1);
  for (let hour = 1; hour <= 10; hour++) await tick(poller, hour * 3600, []);
  assert.equal(failedSaves, 11);
  assert.equal(stored.size, 1, "still kept after ten hours");
  for (let hour = 11; hour <= 24; hour++) await tick(poller, hour * 3600, []);
  assert.equal(failedSaves, 12);
  assert.equal(stored.size, 0);
  await poller.stop();
}

{
  // Polling is turned off for the server during a play
  reset();
  const poller = await startAt(0, [session(0)]);
  for (let second = 5; second <= 60; second += 5) await tick(poller, second, [session(second)]);
  isPollingEnabled = false;
  await poller.reloadServerConfig(1);
  for (let second = 65; second <= 95; second += 5) await tick(poller, second, [session(second)]);
  await poller.stop();
  assert.deepEqual(plays(), [{ seconds: 65, from: 0, to: 65 }], "the play ends");
}

setSystemTime();
