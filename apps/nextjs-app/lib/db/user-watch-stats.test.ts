import { describe, expect, test } from "bun:test";
import { emptyUserWatchStats, mergeUserWatchStats } from "./user-watch-stats";

describe("mergeUserWatchStats", () => {
  test("joins watch time with plays and streaks per user", () => {
    const stats = mergeUserWatchStats({
      watchTime: [
        { userId: "a", totalWatchTime: 3600 },
        { userId: "b", totalWatchTime: 60 },
      ],
      activity: [
        { userId: "a", totalPlays: 4, longestStreak: 3 },
        { userId: "c", totalPlays: 1, longestStreak: 1 },
      ],
    });
    expect(stats.get("a")).toEqual({
      total_watch_time: 3600,
      total_plays: 4,
      longest_streak: 3,
    });
    // Excluded from watch time (e.g. excluded libraries) but still has plays.
    expect(stats.get("c")).toEqual({
      total_watch_time: 0,
      total_plays: 1,
      longest_streak: 1,
    });
    expect(stats.get("b")).toEqual({
      total_watch_time: 60,
      total_plays: 0,
      longest_streak: 0,
    });
  });

  test("skips rows without a user id", () => {
    const stats = mergeUserWatchStats({
      watchTime: [{ userId: null, totalWatchTime: 10 }],
      activity: [{ userId: null, totalPlays: 1, longestStreak: 1 }],
    });
    expect(stats.size).toBe(0);
  });

  test("empty stats are zeros", () => {
    expect(emptyUserWatchStats()).toEqual({
      total_watch_time: 0,
      total_plays: 0,
      longest_streak: 0,
    });
  });
});
