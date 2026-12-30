import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { SessionPoller } from "./session-poller";
import type { JellyfinSession, TrackedSession } from "../jellyfin/types";

function createMockTrackedSession(overrides: Partial<TrackedSession> = {}): TrackedSession {
  const now = new Date();
  return {
    sessionKey: "test-session",
    userJellyfinId: "user-1",
    userName: "TestUser",
    sessionId: "jellyfin-session-1",
    itemId: "item-1",
    itemName: "Test Movie",
    positionTicks: 10_000_000,
    runtimeTicks: 600_000_000,
    playDuration: 100,
    startTime: new Date(now.getTime() - 120_000),
    lastUpdateTime: new Date(now.getTime() - 5_000), // 5s ago
    isPaused: false,
    ...overrides,
  };
}

describe("SessionPoller duration calculation and clamping", () => {
  const poller = new SessionPoller();

  test("calculateDuration adds elapsed time when playing normally", () => {
    const lastUpdate = new Date(Date.now() - 5_000); // 5 seconds ago
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: lastUpdate,
      isPaused: false,
    });

    const duration = poller.calculateDuration(session, false);
    // Should add ~5 seconds (within 1s margin for test execution time)
    expect(duration).toBeGreaterThanOrEqual(105);
    expect(duration).toBeLessThanOrEqual(106);
  });

  test("calculateDuration does not add time when paused", () => {
    const lastUpdate = new Date(Date.now() - 10_000);
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: lastUpdate,
      isPaused: true,
    });

    const duration = poller.calculateDuration(session, true);
    expect(duration).toBe(100);
  });

  test("calculateDuration clamps elapsed time across large gaps (e.g. 1 hour poll gap / crash)", () => {
    const oneHourAgo = new Date(Date.now() - 3600 * 1000); // 3600 seconds ago
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: oneHourAgo,
      isPaused: false,
    });

    const duration = poller.calculateDuration(session, false);
    // Max gap clamp for default 5s interval is 15s
    expect(duration).toBe(115);
  });

  test("getFinalDuration adds elapsed time when playing", () => {
    const now = new Date();
    const lastUpdate = new Date(now.getTime() - 4_000); // 4 seconds ago
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: lastUpdate,
      isPaused: false,
    });

    const duration = poller.getFinalDuration(session, now);
    expect(duration).toBe(104);
  });

  test("getFinalDuration does not add time when paused", () => {
    const now = new Date();
    const lastUpdate = new Date(now.getTime() - 10_000);
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: lastUpdate,
      isPaused: true,
    });

    const duration = poller.getFinalDuration(session, now);
    expect(duration).toBe(100);
  });

  test("getFinalDuration clamps elapsed time across large gaps (e.g. downtime / crash)", () => {
    const now = new Date();
    const twoHoursAgo = new Date(now.getTime() - 7200 * 1000);
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: twoHoursAgo,
      isPaused: false,
    });

    const duration = poller.getFinalDuration(session, now);
    // Clamped to maxGapSeconds (15s)
    expect(duration).toBe(115);
  });
});

describe("SessionPoller play lifecycle", () => {
  const start = new Date("2026-01-01T20:00:00.000Z").getTime();
  // Jellyfin's clock runs an hour ahead here, which must not matter
  const jellyfinClockOffsetMs = 3600_000;

  type SavedPlay = { itemId?: string; seconds: number; endedAfter: number };

  function setup() {
    const saved: SavedPlay[] = [];
    let poller = new SessionPoller();
    const stub = () => {
      Reflect.set(poller, "persistActiveSessions", async () => {});
      Reflect.set(
        poller,
        "resolveNowPlayingItem",
        async (_server: unknown, session: JellyfinSession) => ({
          itemId: session.NowPlayingItem?.Id,
          resolvedVia: "item",
        })
      );
      Reflect.set(
        poller,
        "savePlaybackRecord",
        async (...args: [unknown, TrackedSession, number, number, boolean, Date]) => {
          const [, tracked, seconds, , , endTime] = args;
          saved.push({
            itemId: tracked.jellyfinItemId,
            seconds,
            endedAfter: (endTime.getTime() - start) / 1000,
          });
        }
      );
    };
    stub();

    const poll = async (second: number, session?: Partial<PlayingSession>) => {
      setSystemTime(new Date(start + second * 1000));
      await Reflect.apply(Reflect.get(poller, "processSessions"), poller, [
        { id: 1 },
        session ? [playing({ position: second, checkIn: second, ...session })] : [],
      ]);
    };

    // What a restart of the job server does with the plays it was tracking
    const reload = () => {
      const [tracked] = trackedPlays(poller);
      const payload = Reflect.apply(Reflect.get(poller, "serializeTrackedSession"), poller, [
        tracked,
      ]);
      const before = poller;
      poller = new SessionPoller();
      stub();
      const restored: TrackedSession = Reflect.apply(
        Reflect.get(before, "deserializeTrackedSession"),
        before,
        [JSON.parse(JSON.stringify(payload))]
      );
      Reflect.get(poller, "trackedSessions").set(
        "server_1",
        new Map([[restored.sessionKey, restored]])
      );
    };

    return { saved, poll, reload, active: () => poller.getActiveSessions(1) };
  }

  function trackedPlays(poller: SessionPoller): TrackedSession[] {
    return Array.from(Reflect.get(poller, "trackedSessions").get("server_1").values());
  }

  interface PlayingSession {
    position: number;
    checkIn: number | null;
    paused: boolean;
    item: string;
  }

  function playing({ position, checkIn, paused, item }: Partial<PlayingSession>): JellyfinSession {
    return {
      Id: "device-1",
      UserId: "viewer",
      NowPlayingItem: { Id: item ?? "movie", Type: "Movie", RunTimeTicks: 72_000_000_000 },
      PlayState: { PositionTicks: (position ?? 0) * 10_000_000, IsPaused: paused ?? false },
      LastPlaybackCheckIn:
        checkIn === null || checkIn === undefined
          ? undefined
          : new Date(start + jellyfinClockOffsetMs + checkIn * 1000).toISOString(),
    };
  }

  afterEach(() => {
    setSystemTime();
  });

  test("a session missing from every other poll stays one play with its full time", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 600; second += 5) {
      await poll(second, second % 10 === 0 ? {} : undefined);
    }
    expect(saved).toEqual([]);

    for (let second = 605; second <= 640; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 605, endedAfter: 605 }]);
  });

  test("a stopped play ends after the grace period, without counting it", async () => {
    const { saved, poll, active } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    for (let second = 65; second <= 90; second += 5) await poll(second);
    expect(saved).toEqual([]);
    expect(active()).toHaveLength(1);

    await poll(95);
    expect(saved).toEqual([{ itemId: "movie", seconds: 65, endedAfter: 65 }]);
    expect(active()).toHaveLength(0);
  });

  test("the next item saves the one before it, also after a gap", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    for (let second = 65; second <= 75; second += 5) await poll(second);
    await poll(80, { item: "next", position: 0 });
    expect(saved).toEqual([{ itemId: "movie", seconds: 65, endedAfter: 65 }]);
  });

  test("a player that stops checking in is counted for five minutes at most", async () => {
    const { saved, poll } = setup();
    // The position goes on by itself in Jellyfin, long after the TV is gone
    for (let second = 0; second <= 7200; second += 5) {
      await poll(second, { checkIn: Math.min(second, 60) });
    }
    for (let second = 7205; second <= 7240; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 360, endedAfter: 360 }]);
  });

  test("counting goes on when a silent player checks in again", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 900; second += 5) {
      await poll(second, { checkIn: second > 60 && second < 660 ? 60 : second });
    }
    for (let second = 905; second <= 940; second += 5) await poll(second);
    // 360 s up to the limit, then 655 s to 905 s
    expect(saved).toEqual([{ itemId: "movie", seconds: 610, endedAfter: 905 }]);
  });

  test("a long pause without check-ins does not end or shorten the play", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 1300; second += 5) {
      const paused = second >= 60 && second < 1260;
      await poll(second, { paused, checkIn: paused ? 60 : second });
    }
    for (let second = 1305; second <= 1340; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 105, endedAfter: 1305 }]);
  });

  test("a client without check-ins keeps counting", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 900; second += 5) await poll(second, { checkIn: null });
    for (let second = 905; second <= 940; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 905, endedAfter: 905 }]);
  });

  test("a restart remembers how long the player has been silent", async () => {
    const { saved, poll, reload } = setup();
    for (let second = 0; second <= 1200; second += 5) {
      if (second === 200) reload();
      await poll(second, { checkIn: Math.min(second, 60) });
    }
    for (let second = 1205; second <= 1240; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 360, endedAfter: 360 }]);
  });
});
