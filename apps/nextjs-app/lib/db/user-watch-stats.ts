export interface UserWatchStatsRow {
  total_watch_time: number;
  total_plays: number;
  longest_streak: number;
}

export function emptyUserWatchStats(): UserWatchStatsRow {
  return { total_watch_time: 0, total_plays: 0, longest_streak: 0 };
}

/**
 * Joins per-user watch time (which honours statistics exclusions) with
 * per-user plays and streaks (which don't), keyed by user id. A user missing
 * from one side gets zeros for it.
 */
export function mergeUserWatchStats({
  watchTime,
  activity,
}: {
  watchTime: { userId: string | null; totalWatchTime: number }[];
  activity: {
    userId: string | null;
    totalPlays: number;
    longestStreak: number;
  }[];
}): Map<string, UserWatchStatsRow> {
  const stats = new Map<string, UserWatchStatsRow>();
  const entry = (userId: string): UserWatchStatsRow => {
    const existing = stats.get(userId);
    if (existing) return existing;
    const created = emptyUserWatchStats();
    stats.set(userId, created);
    return created;
  };

  for (const row of watchTime) {
    if (row.userId) entry(row.userId).total_watch_time = row.totalWatchTime;
  }
  for (const row of activity) {
    if (!row.userId) continue;
    const target = entry(row.userId);
    target.total_plays = row.totalPlays;
    target.longest_streak = row.longestStreak;
  }
  return stats;
}
