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

    const duration = poller.calculateDuration({
      tracked: session,
      positionTicks: session.positionTicks,
      now: new Date(),
    });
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

    const duration = poller.calculateDuration({
      tracked: session,
      positionTicks: session.positionTicks,
      now: new Date(),
    });
    expect(duration).toBe(100);
  });

  test("calculateDuration clamps elapsed time across large gaps (e.g. 1 hour poll gap / crash)", () => {
    const oneHourAgo = new Date(Date.now() - 3600 * 1000); // 3600 seconds ago
    const session = createMockTrackedSession({
      playDuration: 100,
      lastUpdateTime: oneHourAgo,
      isPaused: false,
    });

    const duration = poller.calculateDuration({
      tracked: session,
      positionTicks: session.positionTicks,
      now: new Date(),
    });
    // Only 15s, as the position did not move on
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
    const progress: { user: string; percent: number; completed: boolean }[] = [];
    let saveTakesSeconds = 0;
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
          const [, tracked, seconds, percent, completed, endTime] = args;
          progress.push({ user: tracked.userJellyfinId, percent, completed });
          setSystemTime(new Date(Date.now() + saveTakesSeconds * 1000));
          saved.push({
            itemId: tracked.jellyfinItemId,
            seconds,
            endedAfter: (endTime.getTime() - start) / 1000,
          });
          return true;
        }
      );
    };
    stub();

    const poll = async (second: number, ...sessions: (Partial<PlayingSession> | undefined)[]) => {
      setSystemTime(new Date(start + second * 1000));
      await Reflect.apply(Reflect.get(poller, "processSessions"), poller, [
        { id: 1 },
        sessions.flatMap((session) =>
          session ? [playing({ position: second, checkIn: second, ...session })] : []
        ),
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

    return {
      saved,
      progress,
      poll,
      reload,
      active: () => poller.getActiveSessions(1),
      setPollInterval: (ms: number) => Reflect.set(poller, "currentPollIntervalMs", ms),
      setSaveTime: (seconds: number) => {
        saveTakesSeconds = seconds;
      },
    };
  }

  function trackedPlays(poller: SessionPoller): TrackedSession[] {
    return Array.from(Reflect.get(poller, "trackedSessions").get("server_1").values());
  }

  interface PlayingSession {
    position: number;
    checkIn: number | null;
    paused: boolean;
    item: string;
    user: string;
    device: string;
  }

  function playing({
    position,
    checkIn,
    paused,
    item,
    user,
    device,
  }: Partial<PlayingSession>): JellyfinSession {
    return {
      Id: device ?? "device-1",
      UserId: user ?? "viewer",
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
    const { saved, progress, poll } = setup();
    // The position goes on by itself in Jellyfin, long after the TV is gone
    for (let second = 0; second <= 7200; second += 5) {
      await poll(second, { checkIn: Math.min(second, 60) });
    }
    for (let second = 7205; second <= 7240; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 360, endedAfter: 360 }]);
    // 60 s into a film of two hours, where it last checked in
    expect(progress[0]?.percent).toBeCloseTo((60 / 7200) * 100);
    expect(progress[0]?.completed).toBe(false);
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

  test("failed polls do not use up the grace period", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    // Nothing succeeds until 100 s, and that poll happens to lack the session
    await poll(100);
    for (let second = 105; second <= 160; second += 5) await poll(second, {});
    expect(saved).toEqual([]);

    for (let second = 165; second <= 195; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 165, endedAfter: 165 }]);
  });

  test("gaps up to the grace period count in full when playback went on", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 600; second += 5) {
      await poll(second, second % 30 === 0 ? {} : undefined);
    }
    for (let second = 605; second <= 635; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 605, endedAfter: 605 }]);
  });

  test("a stop and resume within the grace period does not count the stop", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    for (let second = 65; second <= 85; second += 5) await poll(second);
    for (let second = 90; second <= 120; second += 5) await poll(second, { position: second - 30 });
    for (let second = 125; second <= 155; second += 5) await poll(second);
    // 60 s, at most 15 s of the 30 s stop, then 90 s to 125 s
    expect(saved).toEqual([{ itemId: "movie", seconds: 110, endedAfter: 125 }]);
  });

  test("another user on the same device starts a play of their own", async () => {
    const { saved, progress, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, { user: "first" });
    for (let second = 65; second <= 80; second += 5) await poll(second);
    for (let second = 85; second <= 145; second += 5) await poll(second, { user: "second" });
    for (let second = 150; second <= 180; second += 5) await poll(second);
    expect(progress.map((play) => play.user)).toEqual(["first", "second"]);
    expect(saved).toEqual([
      { itemId: "movie", seconds: 65, endedAfter: 65 },
      { itemId: "movie", seconds: 65, endedAfter: 150 },
    ]);
  });

  test("starting an item over saves the play before it", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 120; second += 5) await poll(second, {});
    await poll(125, { position: 0 });
    expect(saved).toEqual([{ itemId: "movie", seconds: 125, endedAfter: 125 }]);
  });

  test("a play that ended during a database outage does not count the outage", async () => {
    const { saved, poll, setPollInterval } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    setPollInterval(60_000);
    await poll(120);
    setPollInterval(5_000);
    for (let second = 125; second <= 150; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 65, endedAfter: 65 }]);
  });

  test("a slow save does not add time to the other plays", async () => {
    const { saved, poll, setSaveTime } = setup();
    const other = { device: "device-2", item: "other" };
    for (let second = 0; second <= 60; second += 5) await poll(second, {}, other);
    setSaveTime(10);
    await poll(65, { item: "next", position: 0 }, other);
    setSaveTime(0);
    for (let second = 80; second <= 120; second += 5) await poll(second, undefined, other);
    for (let second = 125; second <= 155; second += 5) await poll(second);
    expect(saved.find((play) => play.itemId === "other")).toEqual({
      itemId: "other",
      seconds: 125,
      endedAfter: 125,
    });
  });

  test("slow polls lose no fractions of a second", async () => {
    const { saved, poll } = setup();
    for (let tick = 0; tick <= 100; tick++) await poll(tick * 5.6, {});
    for (let second = 565; second <= 600; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 565, endedAfter: 565 }]);
  });

  test("a play that went on during a long downtime stays one play", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    for (let second = 660; second <= 720; second += 5) await poll(second, {});
    for (let second = 725; second <= 755; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 725, endedAfter: 725 }]);
  });

  test("the same item watched again after a long downtime is a new play", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, {});
    for (let second = 7200; second <= 7260; second += 5) {
      await poll(second, { position: second - 7100 });
    }
    for (let second = 7265; second <= 7295; second += 5) await poll(second);
    expect(saved).toEqual([
      { itemId: "movie", seconds: 65, endedAfter: 65 },
      { itemId: "movie", seconds: 65, endedAfter: 7265 },
    ]);
  });

  test("a play still paused after a long downtime stays one play", async () => {
    const { saved, poll } = setup();
    for (let second = 0; second <= 60; second += 5) await poll(second, { paused: second === 60 });
    for (let second = 3600; second <= 3660; second += 5) {
      await poll(second, { position: 60, paused: second < 3630 });
    }
    for (let second = 3665; second <= 3695; second += 5) await poll(second);
    expect(saved).toEqual([{ itemId: "movie", seconds: 95, endedAfter: 3665 }]);
  });
});
