import "server-only";

import {
  db,
  type ItemLimitsPolicy,
  items,
  saveItemLimits,
  sessions,
  type User,
  users,
} from "@streamystats/database";
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  lte,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { cookies } from "next/headers";
import { jellyfinHeaders } from "@/lib/jellyfin-auth";
import { getInternalUrl } from "../server-url";
import { getSession } from "../session";
import {
  mapWatchTimePerWeekDayByType,
  type WatchTimePerWeekDayByType,
} from "../watch-time-per-week-day";
import {
  getWatchTimePeriodStarts,
  mapWatchTimePeriodTotals,
  type WatchTimePeriodTotals,
} from "../watch-time-periods";
import { getStatisticsExclusions } from "./exclusions";
import { isBetterDisplayName, normalizeGenre } from "./genres";
import { genresOrSeriesGenres } from "./item-genres";
import { getServer } from "./server";
import { atTimezone, getServerTimezone } from "./server-time";
import { toSessionDateRange } from "./session-date-range";
import { emptyUserWatchStats, mergeUserWatchStats } from "./user-watch-stats";

interface JellyfinUser {
  Id: string;
  Name: string;
  // IsAdministrator: boolean;
  IsDisabled: boolean;
  Policy: {
    IsAdministrator: boolean;
  };
  // Add other fields as needed
}

export const getUser = async ({
  name,
  serverId,
}: {
  name: string;
  serverId: string | number;
}): Promise<User | null> => {
  const user = await db.query.users.findFirst({
    where: and(eq(users.name, name), eq(users.serverId, Number(serverId))),
  });
  return user || null;
};

export const getUserById = async ({
  userId,
  serverId,
}: {
  userId: string;
  serverId: string | number;
}): Promise<User | null> => {
  const user = await db.query.users.findFirst({
    where: and(eq(users.id, userId), eq(users.serverId, Number(serverId))),
  });
  return user || null;
};

export const getUsers = async ({
  serverId,
}: {
  serverId: string | number;
}): Promise<User[]> => {
  return await db.query.users.findMany({
    where: eq(users.serverId, Number(serverId)),
  });
};

export interface SignedInJellyfinUser {
  Id: string;
  Name: string;
  Policy: ItemLimitsPolicy & {
    IsAdministrator: boolean;
    EnableAllFolders?: boolean;
    EnabledFolders?: string[];
  };
}

/**
 * Store someone who signs in before the user sync has seen them. Without it a
 * new user has no known libraries, so every list would be empty, and some
 * cached that way for a while. The sync fills in the rest and keeps it current.
 * Limits on single items are stored with them: without a record of any, a user
 * counts as having none.
 */
export const addUserOnSignIn = async ({
  serverId,
  user,
}: {
  serverId: number;
  user: SignedInJellyfinUser;
}): Promise<void> => {
  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({
        id: user.Id,
        name: user.Name,
        serverId,
        isAdministrator: user.Policy.IsAdministrator,
        enableAllFolders: user.Policy.EnableAllFolders ?? false,
        enabledFolders: user.Policy.EnabledFolders ?? [],
      })
      .onConflictDoNothing();
    await saveItemLimits({
      tx,
      serverId,
      userId: user.Id,
      policy: user.Policy,
    });
  });
};

export interface WatchTimePerWeekDay {
  day: string;
  watchTime: number;
}

export const getWatchTimePerWeekDay = async ({
  serverId,
  userId,
  startDate,
  endDate,
  viewerUserId,
}: {
  serverId: string | number;
  userId?: string | number;
  startDate?: string;
  endDate?: string;
  viewerUserId?: string;
}): Promise<WatchTimePerWeekDay[]> => {
  const timezone = await getServerTimezone(serverId);
  const { start, end } = toSessionDateRange({ startDate, endDate, timezone });
  const startedAt = atTimezone(sessions.startTime, timezone);

  // Get exclusion settings
  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  // Build the where condition based on whether userId is provided
  const whereConditions: SQL[] = [eq(sessions.serverId, Number(serverId))];
  if (userId !== undefined) {
    whereConditions.push(eq(sessions.userId, String(userId)));
  }
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  // Use SQL GROUP BY for aggregation instead of fetching all rows
  const result = await db
    .select({
      weekDay: sql<string>`TRIM(TO_CHAR(${startedAt}, 'Day'))`.as("weekDay"),
      watchTime: sum(sessions.playDuration).as("watchTime"),
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`TRIM(TO_CHAR(${startedAt}, 'Day'))`);

  // Convert to map for easy lookup
  const resultMap: Record<string, number> = {};
  for (const row of result) {
    if (row.weekDay) {
      resultMap[row.weekDay] = Number(row.watchTime || 0);
    }
  }

  // Return ordered array (Monday-Sunday)
  const daysOfWeek = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];

  return daysOfWeek.map((day) => ({
    day,
    watchTime: resultMap[day] || 0,
  }));
};

export const getWatchTimePerWeekDayByType = async ({
  serverId,
  userId,
  startDate,
  endDate,
  viewerUserId,
}: {
  serverId: string | number;
  userId?: string | number;
  startDate?: string;
  endDate?: string;
  viewerUserId?: string;
}): Promise<WatchTimePerWeekDayByType[]> => {
  const timezone = await getServerTimezone(serverId);
  const { start, end } = toSessionDateRange({ startDate, endDate, timezone });
  const startedAt = atTimezone(sessions.startTime, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  const whereConditions: SQL[] = [eq(sessions.serverId, Number(serverId))];
  if (userId !== undefined) {
    whereConditions.push(eq(sessions.userId, String(userId)));
  }
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  const result = await db
    .select({
      weekDay: sql<string>`TRIM(TO_CHAR(${startedAt}, 'Day'))`.as("weekDay"),
      itemType: items.type,
      watchTime: sum(sessions.playDuration).as("watchTime"),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`TRIM(TO_CHAR(${startedAt}, 'Day'))`, items.type);

  return mapWatchTimePerWeekDayByType(result);
};

export interface WatchTimePerHour {
  hour: number;
  watchTime: number;
}

export const getWatchTimePerHour = async ({
  serverId,
  userId,
  startDate,
  endDate,
  viewerUserId,
}: {
  serverId: string | number;
  userId?: string | number;
  startDate?: string;
  endDate?: string;
  viewerUserId?: string;
}): Promise<WatchTimePerHour[]> => {
  const timezone = await getServerTimezone(serverId);
  const { start, end } = toSessionDateRange({ startDate, endDate, timezone });
  const startedAt = atTimezone(sessions.startTime, timezone);

  // Get exclusion settings
  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  // Build the where condition based on whether userId is provided
  const whereConditions: SQL[] = [eq(sessions.serverId, Number(serverId))];
  if (userId !== undefined) {
    whereConditions.push(eq(sessions.userId, String(userId)));
  }
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  // Use SQL GROUP BY for aggregation instead of fetching all rows
  const result = await db
    .select({
      hour: sql<number>`EXTRACT(HOUR FROM ${startedAt})`.as("hour"),
      watchTime: sum(sessions.playDuration).as("watchTime"),
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`EXTRACT(HOUR FROM ${startedAt})`)
    .orderBy(sql`EXTRACT(HOUR FROM ${startedAt})`);

  return result.map((row) => ({
    hour: Number(row.hour),
    watchTime: Number(row.watchTime || 0),
  }));
};

export const getTotalWatchTime = async ({
  serverId,
  userId,
  startDate,
  endDate,
  viewerUserId,
}: {
  serverId: string | number;
  userId?: string | number;
  startDate?: string;
  endDate?: string;
  viewerUserId?: string;
}): Promise<number> => {
  const timezone = await getServerTimezone(serverId);
  const { start, end } = toSessionDateRange({ startDate, endDate, timezone });

  // Get exclusion settings
  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  // Build the where condition based on whether userId is provided
  const whereConditions: SQL[] = [eq(sessions.serverId, Number(serverId))];
  if (userId !== undefined) {
    whereConditions.push(eq(sessions.userId, String(userId)));
  }
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  const result = await db
    .select({
      playDuration: sum(sessions.playDuration),
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions));

  return Number(result[0]?.playDuration || 0);
};

/**
 * Total watch time over all time, plus the watch time since the start of the
 * current year, month and week. Unlike getTotalWatchTime this ignores any
 * selected date range, so the numbers are always comparable.
 */
export const getWatchTimePeriodTotals = async ({
  serverId,
  userId,
  viewerUserId,
  now,
}: {
  serverId: string | number;
  userId?: string | number;
  viewerUserId?: string;
  now?: Date;
}): Promise<WatchTimePeriodTotals> => {
  const starts = getWatchTimePeriodStarts(now);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  const whereConditions: SQL[] = [eq(sessions.serverId, Number(serverId))];
  if (userId !== undefined) {
    whereConditions.push(eq(sessions.userId, String(userId)));
  }
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  const since = (start: Date) =>
    sql<
      string | null
    >`sum(${sessions.playDuration}) filter (where ${gte(sessions.startTime, start)})`;

  const result = await db
    .select({
      total: sum(sessions.playDuration),
      year: since(starts.year),
      month: since(starts.month),
      week: since(starts.week),
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions));

  return mapWatchTimePeriodTotals(result[0]);
};

interface UserWithWatchTime {
  [key: string]: number;
}

export const getTotalWatchTimeForUsers = async ({
  serverId,
  userIds,
}: {
  serverId: string | number;
  userIds: string[] | number[];
}): Promise<UserWithWatchTime> => {
  if (userIds.length === 0) {
    return {};
  }

  const stringUserIds = userIds.map((id) => String(id));
  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
  );

  const results = await db
    .select({
      userId: sessions.userId,
      totalWatchTime: sum(sessions.playDuration),
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(
      and(
        eq(sessions.serverId, Number(serverId)),
        inArray(sessions.userId, stringUserIds),
        userExclusion,
        itemLibraryExclusion,
      ),
    )
    .groupBy(sessions.userId);

  const watchTimeMap: UserWithWatchTime = {};

  for (const result of results) {
    if (result.userId) {
      watchTimeMap[result.userId] = Number(result.totalWatchTime || 0);
    }
  }

  // Ensure all requested users are included, even if they have no sessions
  for (const userId of stringUserIds) {
    if (!(userId in watchTimeMap)) {
      watchTimeMap[userId] = 0;
    }
  }

  return watchTimeMap;
};

export type UserActivityPerDay = Record<string, number>;

export const getUserActivityPerDay = async ({
  serverId,
  startDate,
  endDate,
  viewerUserId,
}: {
  serverId: string | number;
  startDate: string;
  endDate: string;
  viewerUserId?: string;
}): Promise<UserActivityPerDay> => {
  // Get exclusion settings
  const { userExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  const timezone = await getServerTimezone(serverId);
  const startedAt = atTimezone(sessions.startTime, timezone);
  const { start, end } = toSessionDateRange({ startDate, endDate, timezone });

  const whereConditions: (SQL | undefined)[] = [
    eq(sessions.serverId, Number(serverId)),
    start && gte(sessions.startTime, start),
    end && lte(sessions.startTime, end),
  ];

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }

  // Get sessions with date and user information
  const sessionData = await db
    .select({
      date: sql<string>`DATE(${startedAt})`.as("date"),
      userId: sessions.userId,
    })
    .from(sessions)
    .where(and(...whereConditions));

  // Group by date and count distinct users manually
  const activityMap: UserActivityPerDay = {};
  const dateUserSets: Record<string, Set<string>> = {};

  for (const session of sessionData) {
    if (session.date && session.userId) {
      if (!dateUserSets[session.date]) {
        dateUserSets[session.date] = new Set();
      }
      dateUserSets[session.date].add(session.userId);
    }
  }

  // Convert sets to counts
  for (const [date, userSet] of Object.entries(dateUserSets)) {
    activityMap[date] = userSet.size;
  }

  return activityMap;
};

/**
 * Gets the current user from the signed session cookie.
 * The session is cryptographically signed, so it cannot be tampered with.
 */
export const getMe = async (): Promise<User | null> => {
  const session = await getSession();
  if (!session) {
    return null;
  }

  return {
    id: session.id,
    name: session.name,
    serverId: session.serverId,
  } as User;
};

/**
 * Checks if the current user is an admin from the signed session.
 * This is a fast check using the cryptographically signed session cookie.
 */
export const isUserAdmin = async (
  serverId?: number | string,
): Promise<boolean> => {
  const session = await getSession();
  if (!session?.isAdmin) return false;
  if (
    serverId !== undefined &&
    serverId !== null &&
    Number(session.serverId) !== Number(serverId)
  ) {
    return false;
  }
  return true;
};

/**
 * Get the viewer user ID for library access filtering.
 * Returns undefined for admins (no restrictions), or the user's ID for non-admins.
 */
export const getViewerUserId = async (): Promise<string | undefined> => {
  const session = await getSession();
  // Undefined would mean unrestricted, so nobody is a user without libraries.
  if (!session) return "";
  return session.isAdmin ? undefined : session.id;
};

/**
 * Validates admin status against the live Jellyfin server.
 * Use this for security-critical operations where you need real-time verification.
 */
export const validateAdminWithJellyfin = async (): Promise<boolean> => {
  const session = await getSession();

  if (!session) {
    return false;
  }

  const server = await getServer({ serverId: session.serverId });
  if (!server) {
    return false;
  }

  const c = await cookies();
  const token = c.get("streamystats-token");

  try {
    const response = await fetch(`${getInternalUrl(server)}/Users/Me`, {
      method: "GET",
      headers: jellyfinHeaders(token?.value || ""),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      return false;
    }

    const jellyfinUser: JellyfinUser = await response.json();

    if (jellyfinUser.Id !== session.id) {
      return false;
    }

    return jellyfinUser.Policy.IsAdministrator === true;
  } catch {
    return false;
  }
};

// Server-level statistics functions for admin users

export interface UserStatsSummary {
  userId: string;
  userName: string;
  totalWatchTime: number;
  sessionCount: number;
}

export const getUserStatsSummaryForServer = async ({
  serverId,
  startDate,
  endDate,
  userId,
  itemType,
  viewerUserId,
}: {
  serverId: string | number;
  startDate?: string;
  endDate?: string;
  userId?: string;
  itemType?: "Movie" | "Series" | "Episode" | "all";
  viewerUserId?: string;
}): Promise<UserStatsSummary[]> => {
  // Get exclusion settings
  const { userExclusion, itemLibraryExclusion, requiresItemsJoin } =
    await getStatisticsExclusions(Number(serverId), viewerUserId);

  const whereConditions: SQL[] = [
    eq(sessions.serverId, Number(serverId)),
    isNotNull(sessions.startTime),
  ];

  const { start, end } = toSessionDateRange({
    startDate,
    endDate,
    timezone: await getServerTimezone(serverId),
  });
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }

  if (userId) {
    whereConditions.push(eq(sessions.userId, userId));
  }

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }

  const needsItemTypeFilter =
    itemType && itemType !== "all" && itemType !== undefined;

  // Need to join items if we have library exclusions OR item type filter
  const needsItemJoin = needsItemTypeFilter || requiresItemsJoin;

  let query = db
    .select({
      userId: sessions.userId,
      userName: users.name,
      totalWatchTime: sum(sessions.playDuration),
      sessionCount: sql<number>`COUNT(${sessions.id})`.as("sessionCount"),
    })
    .from(sessions)
    .leftJoin(users, eq(sessions.userId, users.id));

  if (needsItemJoin) {
    query = query.innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    );

    if (needsItemTypeFilter) {
      if (itemType === "Series") {
        whereConditions.push(eq(items.type, "Episode"));
      } else {
        whereConditions.push(eq(items.type, itemType));
      }
    }

    whereConditions.push(isNotNull(sessions.itemId));

    // Add library exclusion when joining items
    if (itemLibraryExclusion) {
      whereConditions.push(itemLibraryExclusion);
    }
  }

  const results = await query
    .where(and(...whereConditions))
    .groupBy(sessions.userId, users.name)
    .orderBy(sql`SUM(${sessions.playDuration}) DESC`);

  return results.map(
    (result: {
      userId: string | null;
      userName: string | null;
      totalWatchTime: string | null;
      sessionCount: number;
    }) => ({
      userId: result.userId || "",
      userName: result.userName || "Unknown",
      totalWatchTime: Number(result.totalWatchTime || 0),
      sessionCount: Number(result.sessionCount || 0),
    }),
  );
};

export const getServerStatistics = async ({
  serverId,
}: {
  serverId: string | number;
}) => {
  const [
    totalWatchTime,
    watchTimePerWeekDay,
    watchTimePerHour,
    userStatsSummary,
  ] = await Promise.all([
    getTotalWatchTime({ serverId }),
    getWatchTimePerWeekDay({ serverId }),
    getWatchTimePerHour({ serverId }),
    getUserStatsSummaryForServer({ serverId }),
  ]);

  return {
    totalWatchTime,
    watchTimePerWeekDay,
    watchTimePerHour,
    userStatsSummary,
    totalUsers: userStatsSummary.length,
    totalSessions: userStatsSummary.reduce(
      (sum, user) => sum + user.sessionCount,
      0,
    ),
  };
};

export interface UserWatchStats {
  total_watch_time: number;
  total_plays: number;
  longest_streak: number;
}

export interface UserWithStats extends User {
  watch_stats: UserWatchStats;
  longest_streak: number;
}

export const getUserWatchStats = async ({
  serverId,
  userId,
}: {
  serverId: string | number;
  userId: string;
}): Promise<UserWatchStats> => {
  if (!userId) {
    throw new Error("userId is required for getUserWatchStats");
  }

  const statsByUser = await getWatchStatsByUser({ serverId, userId });
  return statsByUser.get(userId) ?? emptyUserWatchStats();
};

/**
 * Watch stats for every user of a server (or one user) in two set-based
 * queries, instead of a total-watch-time query plus a fetch of each user's
 * whole session history per user.
 *
 * Semantics match the old per-user code: watch time honours the statistics
 * exclusions, plays count sessions with a positive play duration, and the
 * longest streak counts consecutive days, in the server's time zone, with
 * such a session.
 */
const getWatchStatsByUser = async ({
  serverId,
  userId,
}: {
  serverId: string | number;
  userId?: string;
}): Promise<Map<string, UserWatchStats>> => {
  const id = Number(serverId);
  const [{ userExclusion, itemLibraryExclusion }, timezone] = await Promise.all(
    [getStatisticsExclusions(id), getServerTimezone(id)],
  );

  const watchTimeConditions: SQL[] = [eq(sessions.serverId, id)];
  if (userId !== undefined) {
    watchTimeConditions.push(eq(sessions.userId, userId));
  }
  if (userExclusion) {
    watchTimeConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    watchTimeConditions.push(itemLibraryExclusion);
  }

  const userFilter =
    userId !== undefined ? sql`AND s.user_id = ${userId}` : sql``;

  const [watchTimeRows, activityRows] = await Promise.all([
    db
      .select({
        userId: sessions.userId,
        totalWatchTime: sum(sessions.playDuration),
      })
      .from(sessions)
      .leftJoin(
        items,
        and(
          eq(sessions.itemId, items.id),
          eq(sessions.serverId, items.serverId),
        ),
      )
      .where(and(...watchTimeConditions))
      .groupBy(sessions.userId),
    db.execute<{
      user_id: string;
      total_plays: number | string;
      longest_streak: number | string | null;
    }>(sql`
      WITH played AS (
        SELECT s.user_id, s.start_time
        FROM sessions s
        WHERE s.server_id = ${id}
          AND s.play_duration > 0
          AND s.user_id IS NOT NULL
          ${userFilter}
      ),
      days AS (
        SELECT DISTINCT user_id, ${atTimezone(sql`start_time`, timezone)}::date AS day
        FROM played
        WHERE start_time IS NOT NULL
      ),
      islands AS (
        SELECT user_id,
          day - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY day))::int AS island
        FROM days
      ),
      streaks AS (
        SELECT user_id, MAX(island_days) AS longest_streak
        FROM (
          SELECT user_id, island, COUNT(*) AS island_days
          FROM islands
          GROUP BY user_id, island
        ) runs
        GROUP BY user_id
      ),
      plays AS (
        SELECT user_id, COUNT(*) AS total_plays
        FROM played
        GROUP BY user_id
      )
      SELECT plays.user_id, plays.total_plays, streaks.longest_streak
      FROM plays
      LEFT JOIN streaks ON streaks.user_id = plays.user_id
    `),
  ]);

  return mergeUserWatchStats({
    watchTime: watchTimeRows.map((row) => ({
      userId: row.userId,
      totalWatchTime: Number(row.totalWatchTime || 0),
    })),
    activity: Array.from(activityRows, (row) => ({
      userId: row.user_id,
      totalPlays: Number(row.total_plays || 0),
      longestStreak: Number(row.longest_streak || 0),
    })),
  });
};

export const getUsersWithStats = async ({
  serverId,
}: {
  serverId: string | number;
}): Promise<UserWithStats[]> => {
  const [allUsers, statsByUser] = await Promise.all([
    getUsers({ serverId }),
    getWatchStatsByUser({ serverId }),
  ]);

  return allUsers.map((user) => {
    const watchStats = statsByUser.get(user.id) ?? emptyUserWatchStats();
    return {
      ...user,
      watch_stats: watchStats,
      longest_streak: watchStats.longest_streak,
    };
  });
};

export interface GenreStat {
  genre: string;
  watchTime: number;
  playCount: number;
}

export const getUserGenreStats = async ({
  userId,
  serverId,
  viewerUserId,
}: {
  userId: string;
  serverId: string | number;
  viewerUserId?: string;
}): Promise<GenreStat[]> => {
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    Number(serverId),
    viewerUserId,
  );

  const sessionItems = await db
    .select({
      playDuration: sessions.playDuration,
      genres: genresOrSeriesGenres,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(
      and(
        eq(sessions.userId, userId),
        eq(sessions.serverId, Number(serverId)),
        inArray(items.type, ["Movie", "Episode", "Series"]),
        itemLibraryExclusion,
      ),
    );

  const genreMap: Record<
    string,
    { watchTime: number; playCount: number; displayName: string }
  > = {};

  for (const row of sessionItems) {
    if (Array.isArray(row.genres)) {
      for (const genre of row.genres) {
        if (!genre) continue;
        const { key, displayName } = normalizeGenre(genre);
        if (!genreMap[key]) {
          genreMap[key] = { watchTime: 0, playCount: 0, displayName };
        } else if (
          isBetterDisplayName(genreMap[key].displayName, displayName)
        ) {
          genreMap[key].displayName = displayName;
        }
        genreMap[key].watchTime += row.playDuration || 0;
        genreMap[key].playCount += 1;
      }
    }
  }

  return Object.entries(genreMap).map(([_key, stats]) => ({
    genre: stats.displayName,
    watchTime: stats.watchTime,
    playCount: stats.playCount,
  }));
};
