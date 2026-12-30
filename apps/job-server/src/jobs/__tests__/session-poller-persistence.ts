import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { NewSession } from "@streamystats/database";
import * as schema from "@streamystats/database/schema";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { JellyfinSession } from "../../jellyfin/types";

const dialect = new PgDialect();
const server = { id: 1, url: "http://jellyfin.invalid", apiKey: "test-only" };
type ItemRow = { id: string; serverId: number };
type SourceRow = ItemRow & { itemId: string };
type ActiveRow = { serverId: number; sessionKey: string; payload: unknown };
let activeRows: ActiveRow[] = [];
let itemRows: ItemRow[] = [];
let sourceRows: SourceRow[] = [];
const saved: NewSession[] = [];
const database = {
  execute: async () => [],
  select: () => ({
    from: (table: unknown) => {
      // Read whole, without a condition
      if (table === schema.activeSessions) return Promise.resolve(activeRows);
      if (table === schema.servers) return Promise.resolve([server]);
      return {
        where: (condition: SQL) => ({
          limit: async () => {
            const { params } = dialect.sqlToQuery(condition);
            if (table === schema.users) return [{ id: "viewer" }];
            const rows = table === schema.items ? itemRows : sourceRows;
            return rows.filter(
              (row) => row.id === params[0] && row.serverId === params[1],
            );
          },
        }),
      };
    },
  }),
  delete: () => Promise.resolve([]),
  insert: () => ({
    values: (record: NewSession) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          saved.push(record);
          return [{ id: record.id }];
        },
      }),
    }),
  }),
};
mock.module("@streamystats/database", () => ({
  ...schema,
  db: {
    transaction: async (fn: (tx: typeof database) => Promise<void>) =>
      fn(database),
    ...database,
  },
}));
mock.module("../../jellyfin/client", () => ({
  JellyfinClient: {
    fromServer: () => ({ getItemMediaSourceIds: async () => [] }),
  },
}));

// Load the real lifecycle after mocking only database and Jellyfin boundaries.
const { SessionPoller } = await import("../session-poller");
const source: JellyfinSession = {
  Id: "playback-1",
  UserId: "viewer",
  NowPlayingItem: {
    Id: "new-movie",
    Type: "Movie",
    RunTimeTicks: 36_000_000_000,
  },
  PlayState: { PositionTicks: 1_000_000_000, MediaSourceId: "version-source" },
};
const scenarios: {
  name: string;
  items: ItemRow[];
  sources?: SourceRow[];
  expectedId: string | null;
  syncedBeforeStart?: boolean;
}[] = [
  {
    name: "item synced during playback",
    items: [{ id: "new-movie", serverId: 1 }],
    expectedId: "new-movie",
  },
  {
    name: "alternate version synced during playback",
    items: [{ id: "listed-movie", serverId: 1 }],
    sources: [{ id: "version-source", itemId: "listed-movie", serverId: 1 }],
    expectedId: "listed-movie",
  },
  { name: "still unresolved", items: [], expectedId: null },
  {
    name: "item belongs to another server",
    items: [{ id: "new-movie", serverId: 2 }],
    expectedId: null,
  },
  {
    name: "media source belongs to another server",
    items: [{ id: "listed-movie", serverId: 2 }],
    sources: [{ id: "version-source", itemId: "listed-movie", serverId: 2 }],
    expectedId: null,
  },
  {
    name: "already resolved alternate version",
    items: [{ id: "listed-movie", serverId: 1 }],
    sources: [{ id: "version-source", itemId: "listed-movie", serverId: 1 }],
    expectedId: "listed-movie",
    syncedBeforeStart: true,
  },
];

const savedEnd = new Date("2026-01-01T20:10:00.000Z");
for (const scenario of scenarios) {
  itemRows = scenario.syncedBeforeStart ? scenario.items : [];
  sourceRows = scenario.syncedBeforeStart ? (scenario.sources ?? []) : [];
  saved.length = 0;
  const poller = new SessionPoller();
  const tracked = await Reflect.apply(
    Reflect.get(poller, "createTrackedSession"),
    poller,
    [server, source, new Date(Date.now() - 5000)],
  );
  assert.ok(
    tracked &&
      typeof tracked === "object" &&
      "itemId" in tracked &&
      "sessionKey" in tracked,
  );
  assert.equal(
    tracked.itemId,
    scenario.syncedBeforeStart ? scenario.expectedId : null,
  );
  itemRows = scenario.items;
  sourceRows = scenario.sources ?? [];
  const updated = await Reflect.apply(
    Reflect.get(poller, "handleUpdatedSessions"),
    poller,
    [server, [source], new Map([[tracked.sessionKey, tracked]])],
  );
  assert.ok(updated instanceof Map);
  await Reflect.apply(Reflect.get(poller, "savePlaybackRecord"), poller, [
    server,
    updated.get(tracked.sessionKey),
    100,
    10,
    false,
    savedEnd,
  ]);
  assert.equal(saved.length, 1, scenario.name);
  assert.equal(saved[0]?.itemId, scenario.expectedId, scenario.name);
  assert.equal(saved[0]?.playDuration, 100, scenario.name);
  assert.equal(saved[0]?.endTime, savedEnd, scenario.name);
  const rawData = saved[0]?.rawData;
  assert.ok(
    rawData && typeof rawData === "object" && "nowPlayingItemId" in rawData,
  );
  assert.equal(rawData.nowPlayingItemId, "new-movie", scenario.name);
}

// A job server that crashed left its plays behind, last seen three hours ago.
const HOUR_MS = 3_600_000;
const crashedAt = Date.now() - 3 * HOUR_MS;
const at = (offsetMs: number) => new Date(crashedAt + offsetMs).toISOString();
const leftBehind = {
  sessionKey: "sid:playback-1",
  sessionId: "playback-1",
  userJellyfinId: "viewer",
  userName: "Viewer",
  itemId: "new-movie",
  jellyfinItemId: "new-movie",
  positionTicks: 6_000_000_000,
  runtimeTicks: 36_000_000_000,
  playDuration: 600,
  startTime: at(-600_000),
  lastPlaybackCheckIn: at(0),
  lastUpdateTime: at(0),
};
const afterCrash: { name: string; payload: object; seconds: number; endedAt: string }[] = [
  {
    name: "playing when it was last seen",
    payload: { ...leftBehind, isPaused: false, lastCheckInSeenAt: at(0) },
    seconds: 605,
    endedAt: at(5_000),
  },
  {
    name: "paused when it was last seen",
    payload: { ...leftBehind, isPaused: true, lastCheckInSeenAt: at(-60_000) },
    seconds: 600,
    endedAt: at(5_000),
  },
  {
    name: "player already silent",
    payload: { ...leftBehind, isPaused: false, lastCheckInSeenAt: at(-400_000) },
    seconds: 600,
    endedAt: at(-100_000),
  },
  {
    name: "stored by a version without lastCheckInSeenAt",
    payload: { ...leftBehind, isPaused: false },
    seconds: 605,
    endedAt: at(5_000),
  },
];

itemRows = [{ id: "new-movie", serverId: 1 }];
for (const { name, payload, seconds, endedAt } of afterCrash) {
  activeRows = [{ serverId: 1, sessionKey: "sid:playback-1", payload }];
  saved.length = 0;
  const poller = new SessionPoller();
  await Reflect.apply(Reflect.get(poller, "loadPersistedState"), poller, []);
  assert.equal(poller.getActiveSessions(1).length, 1, name);
  // The shutdown flush saves with the same end time as a play that ended
  await Reflect.apply(Reflect.get(poller, "flushSessions"), poller, []);
  assert.equal(saved.length, 1, name);
  assert.equal(saved[0]?.playDuration, seconds, name);
  assert.equal(saved[0]?.endTime?.toISOString(), endedAt, name);
}
