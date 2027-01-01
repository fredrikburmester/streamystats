import "server-only";
import {
  db,
  type Item,
  items,
  sessions,
  type User,
  users,
} from "@streamystats/database";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { getStatisticsExclusions } from "./exclusions";
import {
  type ItemSummary,
  itemSummaryColumns,
  type SessionSummary,
  sessionSummaryColumns,
  type UserSummary,
  userSummaryColumns,
} from "./row-columns";
import { atTimezone, getServerTimezone } from "./server-time";

export interface ItemStats {
  totalViews: number;
  totalWatchTime: number;
  completionRate: number;
  firstWatched: string | null;
  lastWatched: string | null;
  usersWatched: ItemUserStats[];
  watchHistory: ItemWatchHistory[];
  watchCountByMonth: ItemWatchCountByMonth[];
}

export interface ItemUserStats {
  user: User;
  watchCount: number;
  totalWatchTime: number;
  completionRate: number;
  firstWatched: string | null;
  lastWatched: string | null;
}

export interface ItemWatchHistory {
  session: SessionSummary;
  user: UserSummary | null;
  watchDate: string;
  watchDuration: number;
  completionPercentage: number;
  playMethod: string | null;
  deviceName: string | null;
  clientName: string | null;
}

export interface ItemWatchCountByMonth {
  month: number;
  year: number;
  watchCount: number;
  uniqueUsers: number;
  totalWatchTime: number;
}

export interface SeriesEpisodeStats {
  totalSeasons: number;
  totalEpisodes: number;
  watchedEpisodes: number;
  watchedSeasons: number;
}

export interface ItemDetailsResponse {
  item: Item;
  totalViews: number;
  totalWatchTime: number;
  completionRate: number;
  firstWatched: string | null;
  lastWatched: string | null;
  usersWatched: ItemUserStats[];
  watchHistory: ItemWatchHistory[];
  watchCountByMonth: ItemWatchCountByMonth[];
  episodeStats?: SeriesEpisodeStats; // Optional, only for Series
}

/**
 * Get comprehensive item details with statistics
 */
export const getItemDetails = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<ItemDetailsResponse | null> => {
  // Get the item first
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return null;
  }

  // Check access for restricted users (respects both server and user exclusions)
  if (viewerUserId !== undefined && item.libraryId) {
    const { isViewerRestricted, itemLibraryExclusion } =
      await getStatisticsExclusions(item.serverId, viewerUserId);
    if (isViewerRestricted) {
      // The item may also be in a library other than the one it is stored under
      const [accessibleItem] = await db
        .select({ id: items.id })
        .from(items)
        .where(
          and(
            eq(items.serverId, serverId),
            eq(items.id, itemId),
            itemLibraryExclusion,
          ),
        )
        .limit(1);
      if (!accessibleItem) {
        return null;
      }
    }
  }

  // Every number below leaves out excluded users, so they add up. Library
  // exclusions are not applied: they hide an item from lists and totals, while
  // its own page, opened by link, would only show misleading zeros.
  const totalStats = await getItemTotalStats({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });
  const watchDates = await getItemWatchDates({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });
  const completionRate = await getItemCompletionRate({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });
  const usersWatched = await getItemUserStats({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });
  const watchHistory = await getItemWatchHistory({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });
  const watchCountByMonth = await getItemWatchCountByMonth({
    serverId,
    itemId,
    userId,
    viewerUserId,
  });

  // Get episode stats if this is a series
  let episodeStats: SeriesEpisodeStats | undefined;
  if (item.type === "Series") {
    episodeStats = await getSeriesEpisodeStats({
      serverId,
      itemId,
      userId,
      viewerUserId,
    });
  }

  return {
    item,
    totalViews: totalStats.total_views,
    totalWatchTime: totalStats.total_watch_time,
    completionRate: Math.round(completionRate * 10) / 10, // Round to 1 decimal place
    firstWatched: watchDates.first_watched,
    lastWatched: watchDates.last_watched,
    usersWatched: usersWatched,
    watchHistory: watchHistory,
    watchCountByMonth: watchCountByMonth,
    episodeStats: episodeStats,
  };
};

/**
 * What a viewer may see of a title whose own page they can open. An episode can
 * have a rating of its own, and be hidden while its series isn't. Server
 * exclusions alone don't apply on that page.
 */
async function getViewerItemCondition({
  serverId,
  viewerUserId,
}: {
  serverId: number;
  viewerUserId: string | undefined;
}): Promise<SQL | undefined> {
  const { isViewerRestricted, itemLibraryExclusion } =
    await getStatisticsExclusions(serverId, viewerUserId);
  return isViewerRestricted ? itemLibraryExclusion : undefined;
}

/**
 * Get the IDs that plays of an item are recorded under. Jellyfin only plays
 * episodes, never a series or season itself, so those resolve to their episodes.
 */
export const getPlayedItemIds = async ({
  serverId,
  item,
  viewerUserId,
}: {
  serverId: number;
  item: Pick<Item, "id" | "type" | "seriesId">;
  viewerUserId?: string;
}): Promise<string[]> => {
  if (item.type !== "Series" && item.type !== "Season") {
    return [item.id];
  }

  const conditions: SQL[] = [
    eq(items.serverId, serverId),
    eq(items.type, "Episode"),
  ];

  if (item.type === "Series") {
    conditions.push(eq(items.seriesId, item.id));
  } else {
    conditions.push(eq(items.seasonId, item.id));
    // seasonId has no index, seriesId does
    if (item.seriesId) conditions.push(eq(items.seriesId, item.seriesId));
  }

  const access = await getViewerItemCondition({ serverId, viewerUserId });
  if (access) conditions.push(access);

  const episodes = await db
    .select({ id: items.id })
    .from(items)
    .where(and(...conditions));

  return episodes.map((episode) => episode.id);
};

/**
 * Get total views and watch time for an item
 * If userId is provided, scoped to that user only
 * If userId is not provided, shows global data (for all users)
 */
export const getItemTotalStats = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<{ total_views: number; total_watch_time: number }> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return { total_views: 0, total_watch_time: 0 };
  }

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return { total_views: 0, total_watch_time: 0 };
  }

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.playDuration),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const result = await db
    .select({
      total_views: count(sessions.id),
      total_watch_time: sum(sessions.playDuration),
    })
    .from(sessions)
    .where(whereCondition);

  return {
    total_views: result[0]?.total_views || 0,
    total_watch_time: Number(result[0]?.total_watch_time || 0),
  };
};

/**
 * Get first and last watched dates for an item
 * If userId is provided, scoped to that user only
 * If userId is not provided, shows global data (for all users)
 */
export const getItemWatchDates = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<{ first_watched: string | null; last_watched: string | null }> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return { first_watched: null, last_watched: null };
  }

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return { first_watched: null, last_watched: null };
  }

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.startTime),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const result = await db
    .select({
      first_watched: sql<string>`TO_CHAR(MIN(${sessions.startTime}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      last_watched: sql<string>`TO_CHAR(MAX(${sessions.startTime}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(sessions)
    .where(whereCondition);

  return {
    first_watched: result[0]?.first_watched || null,
    last_watched: result[0]?.last_watched || null,
  };
};

/**
 * Get completion rate for an item
 * If userId is provided, scoped to that user only
 * If userId is not provided, shows global data (for all users)
 */
export const getItemCompletionRate = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<number> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return 0;
  }

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return 0;
  }

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.percentComplete),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const result = await db
    .select({
      avg_completion: sql<number>`AVG(${sessions.percentComplete})`,
    })
    .from(sessions)
    .where(whereCondition);

  return Number(result[0]?.avg_completion || 0);
};

/**
 * Get user statistics for an item
 * If userId is provided, shows only that user's stats
 * If userId is not provided, shows all users' stats
 */
export const getItemUserStats = async ({
  itemId,
  userId,
  viewerUserId,
  serverId,
}: {
  itemId: string;
  userId?: string;
  viewerUserId?: string;
  serverId: number;
}): Promise<ItemUserStats[]> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return [];
  }

  // Get exclusion settings if serverId provided
  const exclusions = serverId
    ? await getStatisticsExclusions(serverId)
    : { userExclusion: undefined };

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return [];
  }

  // Build where conditions
  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.userId),
  ];

  if (userId) {
    whereConditions.push(eq(sessions.userId, userId));
  }

  // Add user exclusion filter
  if (exclusions.userExclusion) {
    whereConditions.push(exclusions.userExclusion);
  }

  const userStats = await db
    .select({
      userId: sessions.userId,
      userName: users.name,
      userServerId: users.serverId,
      userCreatedAt: users.createdAt,
      userUpdatedAt: users.updatedAt,
      watch_count: count(sessions.id),
      total_watch_time: sum(sessions.playDuration),
      completion_rate: sql<number>`AVG(${sessions.percentComplete})`,
      first_watched: sql<string>`TO_CHAR(MIN(${sessions.startTime}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      last_watched: sql<string>`TO_CHAR(MAX(${sessions.startTime}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(sessions)
    .leftJoin(users, eq(sessions.userId, users.id))
    .where(and(...whereConditions))
    .groupBy(
      sessions.userId,
      users.name,
      users.serverId,
      users.createdAt,
      users.updatedAt,
    )
    .orderBy(desc(count(sessions.id)));

  // Map to expected format and handle missing users gracefully
  const result = userStats.flatMap((stat) => {
    if (stat.userId === null) return [];
    // Create a user object - use actual user data if available, otherwise create a fallback
    const user = stat.userName
      ? {
          id: stat.userId,
          name: stat.userName,
          serverId: stat.userServerId ?? serverId,
          lastLoginDate: null,
          lastActivityDate: null,
          hasPassword: false,
          hasConfiguredPassword: false,
          hasConfiguredEasyPassword: false,
          enableAutoLogin: false,
          isAdministrator: false,
          isHidden: false,
          isDisabled: false,
          enableUserPreferenceAccess: true,
          enableRemoteControlOfOtherUsers: false,
          enableSharedDeviceControl: false,
          enableRemoteAccess: true,
          enableLiveTvManagement: false,
          enableLiveTvAccess: true,
          enableMediaPlayback: true,
          enableAudioPlaybackTranscoding: true,
          enableVideoPlaybackTranscoding: true,
          enablePlaybackRemuxing: true,
          enableContentDeletion: false,
          enableContentDownloading: false,
          enableSyncTranscoding: true,
          enableMediaConversion: false,
          enableAllDevices: true,
          enableAllChannels: true,
          enableAllFolders: true,
          enabledFolders: [],
          enablePublicSharing: false,
          invalidLoginAttemptCount: 0,
          loginAttemptsBeforeLockout: 3,
          maxActiveSessions: 0,
          remoteClientBitrateLimit: 0,
          authenticationProviderId:
            "Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider",
          passwordResetProviderId:
            "Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider",
          syncPlayAccess: "CreateAndJoinGroups",
          searchVector: null,
          inferWatchtimeOnMarkWatched: null,
          createdAt: stat.userCreatedAt || new Date(),
          updatedAt: stat.userUpdatedAt || new Date(),
        }
      : {
          id: stat.userId,
          name: "Unknown User",
          serverId: 0,
          lastLoginDate: null,
          lastActivityDate: null,
          hasPassword: false,
          hasConfiguredPassword: false,
          hasConfiguredEasyPassword: false,
          enableAutoLogin: false,
          isAdministrator: false,
          isHidden: false,
          isDisabled: false,
          enableUserPreferenceAccess: true,
          enableRemoteControlOfOtherUsers: false,
          enableSharedDeviceControl: false,
          enableRemoteAccess: true,
          enableLiveTvManagement: false,
          enableLiveTvAccess: true,
          enableMediaPlayback: true,
          enableAudioPlaybackTranscoding: true,
          enableVideoPlaybackTranscoding: true,
          enablePlaybackRemuxing: true,
          enableContentDeletion: false,
          enableContentDownloading: false,
          enableSyncTranscoding: true,
          enableMediaConversion: false,
          enableAllDevices: true,
          enableAllChannels: true,
          enableAllFolders: true,
          enabledFolders: [],
          enablePublicSharing: false,
          invalidLoginAttemptCount: 0,
          loginAttemptsBeforeLockout: 3,
          maxActiveSessions: 0,
          remoteClientBitrateLimit: 0,
          authenticationProviderId:
            "Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider",
          passwordResetProviderId:
            "Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider",
          syncPlayAccess: "CreateAndJoinGroups",
          searchVector: null,
          inferWatchtimeOnMarkWatched: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

    return {
      user: user,
      watchCount: stat.watch_count,
      totalWatchTime: Number(stat.total_watch_time || 0),
      completionRate: Math.round((Number(stat.completion_rate) || 0) * 10) / 10,
      firstWatched: stat.first_watched,
      lastWatched: stat.last_watched,
    };
  });

  return result; // No longer filtering out items - handle all users including unknown ones
};

/**
 * Get watch history for an item
 * If userId is provided, shows only that user's history
 * If userId is not provided, shows all users' history
 */
export const getItemWatchHistory = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
  limit = 50,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
  limit?: number;
}): Promise<ItemWatchHistory[]> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return [];
  }

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return [];
  }

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.startTime),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const sessionData = await db
    .select({ sessions: sessionSummaryColumns, users: userSummaryColumns })
    .from(sessions)
    .leftJoin(users, eq(sessions.userId, users.id))
    .where(whereCondition)
    .orderBy(desc(sessions.startTime))
    .limit(limit);

  return sessionData.flatMap((row) => {
    const { startTime } = row.sessions;
    if (!startTime) return [];
    return [
      {
        session: row.sessions,
        user: row.users,
        watchDate: startTime
          .toISOString()
          .replace(/\.(\d{3})Z$/, (_match, ms) => `.${ms}000Z`),
        watchDuration: row.sessions.playDuration || 0,
        completionPercentage: row.sessions.percentComplete || 0,
        playMethod: row.sessions.playMethod,
        deviceName: row.sessions.deviceName,
        clientName: row.sessions.clientName,
      },
    ];
  });
};

/**
 * Get watch count by month for an item
 * If userId is provided, scoped to that user only
 * If userId is not provided, fetch all data (global)
 */
export const getItemWatchCountByMonth = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<ItemWatchCountByMonth[]> => {
  // The item's type decides which plays count towards it
  const item = await db.query.items.findFirst({
    where: and(eq(items.serverId, serverId), eq(items.id, itemId)),
  });

  if (!item) {
    return [];
  }

  const itemIdsToQuery = await getPlayedItemIds({
    serverId,
    item,
    viewerUserId,
  });
  if (itemIdsToQuery.length === 0) {
    return [];
  }

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, itemIdsToQuery),
    isNotNull(sessions.startTime),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const startedAt = atTimezone(
    sessions.startTime,
    await getServerTimezone(serverId),
  );
  const result = await db
    .select({
      month: sql<number>`EXTRACT(MONTH FROM ${startedAt})`,
      year: sql<number>`EXTRACT(YEAR FROM ${startedAt})`,
      watch_count: count(sessions.id),
      unique_users: sql<number>`COUNT(DISTINCT ${sessions.userId})`,
      total_watch_time: sum(sessions.playDuration),
    })
    .from(sessions)
    .where(whereCondition)
    .groupBy(
      sql`EXTRACT(MONTH FROM ${startedAt})`,
      sql`EXTRACT(YEAR FROM ${startedAt})`,
    )
    .orderBy(
      sql`EXTRACT(YEAR FROM ${startedAt})`,
      sql`EXTRACT(MONTH FROM ${startedAt})`,
    );

  return result.map((row) => ({
    month: row.month,
    year: row.year,
    watchCount: row.watch_count,
    uniqueUsers: row.unique_users,
    totalWatchTime: Number(row.total_watch_time || 0),
  }));
};

/**
 * Get season and episode statistics for a series
 * If userId is provided, scoped to that user only
 * If userId is not provided, shows global data (for all users)
 */
export const getSeriesEpisodeStats = async ({
  serverId,
  itemId,
  userId,
  viewerUserId,
}: {
  serverId: number;
  itemId: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<SeriesEpisodeStats> => {
  // Get all episodes for this series
  const allEpisodes = await db
    .select({
      id: items.id,
      seasonNumber: items.parentIndexNumber,
      episodeNumber: items.indexNumber,
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverId),
        eq(items.type, "Episode"),
        eq(items.seriesId, itemId),
        isNotNull(items.parentIndexNumber),
        isNotNull(items.indexNumber),
        await getViewerItemCondition({ serverId, viewerUserId }),
      ),
    );

  const totalEpisodes = allEpisodes.length;
  const seasons = new Set(
    allEpisodes.map((ep) => ep.seasonNumber).filter(Boolean),
  );
  const totalSeasons = seasons.size;

  if (totalEpisodes === 0) {
    return {
      totalSeasons: totalSeasons,
      totalEpisodes: totalEpisodes,
      watchedEpisodes: 0,
      watchedSeasons: 0,
    };
  }

  // Get watched episodes for this series
  const episodeIds = allEpisodes.map((ep) => ep.id);

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const whereCondition = and(
    eq(sessions.serverId, serverId),
    inArray(sessions.itemId, episodeIds),
    isNotNull(sessions.playDuration),
    userId ? eq(sessions.userId, userId) : undefined,
    userExclusion,
  );

  const watchedEpisodeIds = await db
    .selectDistinct({
      itemId: sessions.itemId,
    })
    .from(sessions)
    .where(whereCondition);

  const watchedEpisodeSet = new Set(
    watchedEpisodeIds.map((w) => w.itemId).filter(Boolean),
  );
  const watchedEpisodes = watchedEpisodeSet.size;

  // Calculate watched seasons (seasons with at least one watched episode)
  const watchedSeasonNumbers = new Set();
  for (const episode of allEpisodes) {
    if (watchedEpisodeSet.has(episode.id) && episode.seasonNumber !== null) {
      watchedSeasonNumbers.add(episode.seasonNumber);
    }
  }
  const watchedSeasons = watchedSeasonNumbers.size;

  return {
    totalSeasons: totalSeasons,
    totalEpisodes: totalEpisodes,
    watchedEpisodes: watchedEpisodes,
    watchedSeasons: watchedSeasons,
  };
};

export interface SeasonEpisode {
  seasonNumber: number;
  episodes: ItemSummary[];
}

/**
 * Get all seasons and episodes for a series, grouped by season
 */
export const getSeasonsAndEpisodes = async ({
  serverId,
  seriesId,
  includeDeleted = false,
  viewerUserId,
}: {
  serverId: number;
  seriesId: string;
  includeDeleted?: boolean;
  viewerUserId?: string;
}): Promise<SeasonEpisode[]> => {
  const conditions: SQL[] = [
    eq(items.serverId, serverId),
    eq(items.type, "Episode"),
    eq(items.seriesId, seriesId),
    isNotNull(items.parentIndexNumber),
    isNotNull(items.indexNumber),
  ];
  // Replacing an episode's file in Jellyfin gives it a new item id and
  // soft-deletes the old one, which would otherwise sit next to its
  // replacement in the season.
  if (!includeDeleted) conditions.push(isNull(items.deletedAt));
  const access = await getViewerItemCondition({ serverId, viewerUserId });
  if (access) conditions.push(access);

  const allEpisodes = await db
    .select(itemSummaryColumns)
    .from(items)
    .where(and(...conditions))
    .orderBy(asc(items.parentIndexNumber), asc(items.indexNumber));

  const seasonMap = new Map<number, ItemSummary[]>();

  for (const episode of allEpisodes) {
    const seasonNum = episode.parentIndexNumber;
    if (seasonNum === null) continue;
    const season = seasonMap.get(seasonNum);
    if (season) season.push(episode);
    else seasonMap.set(seasonNum, [episode]);
  }

  const seasons: SeasonEpisode[] = Array.from(seasonMap.entries())
    .map(([seasonNumber, episodes]) => ({
      seasonNumber,
      episodes,
    }))
    .sort((a, b) => a.seasonNumber - b.seasonNumber);

  return seasons;
};

export interface SeasonProgress {
  seasonNumber: number;
  totalEpisodes: number;
  watchedEpisodes: number;
  episodes: Array<{
    episodeNumber: number;
    watched: boolean;
    episodeId: string;
    name: string | null;
  }>;
}

export interface AlmostDoneSeries {
  series: ItemSummary;
  totalEpisodes: number;
  watchedEpisodes: number;
  percentComplete: number;
  seasons: SeasonProgress[];
}

/**
 * Get series that the user has almost finished watching (between minPercent and maxPercent)
 * Default is 50-99% complete
 */
export const getAlmostDoneSeries = async ({
  serverId,
  userId,
  minPercent = 50,
  maxPercent = 99,
  limit = 10,
  viewerUserId,
}: {
  serverId: number | string;
  userId: string;
  minPercent?: number;
  maxPercent?: number;
  limit?: number;
  viewerUserId?: string;
}): Promise<AlmostDoneSeries[]> => {
  const serverIdNum = Number(serverId);

  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverIdNum,
    viewerUserId,
  );

  // Step 1: Get all series that the user has watched at least one episode of
  const watchedSeriesQuery = await db
    .selectDistinct({
      seriesId: items.seriesId,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(
      and(
        eq(sessions.serverId, serverIdNum),
        eq(sessions.userId, userId),
        eq(items.serverId, serverIdNum),
        eq(items.type, "Episode"),
        isNotNull(items.seriesId),
        isNull(items.deletedAt),
        isNotNull(sessions.playDuration),
        ...(itemLibraryExclusion ? [itemLibraryExclusion] : []),
      ),
    );

  const watchedSeriesIds = watchedSeriesQuery
    .map((row) => row.seriesId)
    .filter((id): id is string => id !== null);

  if (watchedSeriesIds.length === 0) {
    return [];
  }

  // Step 2: Get all episodes for these series
  const allEpisodesForSeries = await db
    .select({
      id: items.id,
      seriesId: items.seriesId,
      parentIndexNumber: items.parentIndexNumber,
      indexNumber: items.indexNumber,
      name: items.name,
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverIdNum),
        eq(items.type, "Episode"),
        isNull(items.deletedAt),
        inArray(items.seriesId, watchedSeriesIds),
        isNotNull(items.parentIndexNumber),
        isNotNull(items.indexNumber),
        ...(itemLibraryExclusion ? [itemLibraryExclusion] : []),
      ),
    );

  // Step 3: Get all watched episode IDs for this user
  const episodeIds = allEpisodesForSeries.map((ep) => ep.id);
  if (episodeIds.length === 0) {
    return [];
  }

  const watchedEpisodesQuery = await db
    .selectDistinct({
      itemId: sessions.itemId,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.serverId, serverIdNum),
        eq(sessions.userId, userId),
        inArray(sessions.itemId, episodeIds),
        isNotNull(sessions.playDuration),
      ),
    );

  const watchedEpisodeIds = new Set(
    watchedEpisodesQuery
      .map((row) => row.itemId)
      .filter((id): id is string => id !== null),
  );

  // Step 4: Group episodes by series and calculate progress
  const seriesEpisodeMap = new Map<
    string,
    Array<{
      id: string;
      seasonNumber: number;
      episodeNumber: number;
      name: string | null;
    }>
  >();

  for (const episode of allEpisodesForSeries) {
    if (
      episode.seriesId === null ||
      episode.parentIndexNumber === null ||
      episode.indexNumber === null
    ) {
      continue;
    }

    if (!seriesEpisodeMap.has(episode.seriesId)) {
      seriesEpisodeMap.set(episode.seriesId, []);
    }
    seriesEpisodeMap.get(episode.seriesId)?.push({
      id: episode.id,
      seasonNumber: episode.parentIndexNumber,
      episodeNumber: episode.indexNumber,
      name: episode.name,
    });
  }

  // Step 5: Calculate completion percentage for each series
  const seriesProgress: Array<{
    seriesId: string;
    totalEpisodes: number;
    watchedEpisodes: number;
    percentComplete: number;
    episodes: Array<{
      id: string;
      seasonNumber: number;
      episodeNumber: number;
      name: string | null;
      watched: boolean;
    }>;
  }> = [];

  for (const [seriesId, episodes] of seriesEpisodeMap) {
    const totalEpisodes = episodes.length;
    const episodesWithWatchStatus = episodes.map((ep) => ({
      ...ep,
      watched: watchedEpisodeIds.has(ep.id),
    }));
    const watchedCount = episodesWithWatchStatus.filter(
      (ep) => ep.watched,
    ).length;
    const percentComplete =
      totalEpisodes > 0 ? (watchedCount / totalEpisodes) * 100 : 0;

    if (percentComplete >= minPercent && percentComplete <= maxPercent) {
      seriesProgress.push({
        seriesId,
        totalEpisodes,
        watchedEpisodes: watchedCount,
        percentComplete,
        episodes: episodesWithWatchStatus,
      });
    }
  }

  // Step 6: Sort by percent complete descending (closest to done first)
  seriesProgress.sort((a, b) => b.percentComplete - a.percentComplete);

  // Step 7: Limit results
  const limitedProgress = seriesProgress.slice(0, limit);

  if (limitedProgress.length === 0) {
    return [];
  }

  // Step 8: Fetch series metadata
  const seriesIdsToFetch = limitedProgress.map((p) => p.seriesId);
  const seriesItems = await db
    .select(itemSummaryColumns)
    .from(items)
    .where(
      and(
        eq(items.serverId, serverIdNum),
        eq(items.type, "Series"),
        inArray(items.id, seriesIdsToFetch),
        itemLibraryExclusion,
      ),
    );

  const seriesMap = new Map<string, ItemSummary>();
  for (const series of seriesItems) {
    seriesMap.set(series.id, series);
  }

  // Step 9: Build final result with season breakdown
  const result: AlmostDoneSeries[] = [];

  for (const progress of limitedProgress) {
    const series = seriesMap.get(progress.seriesId);
    if (!series) {
      continue;
    }

    // Group episodes by season
    const seasonMap = new Map<
      number,
      Array<{
        episodeNumber: number;
        watched: boolean;
        episodeId: string;
        name: string | null;
      }>
    >();

    for (const ep of progress.episodes) {
      if (!seasonMap.has(ep.seasonNumber)) {
        seasonMap.set(ep.seasonNumber, []);
      }
      seasonMap.get(ep.seasonNumber)?.push({
        episodeNumber: ep.episodeNumber,
        watched: ep.watched,
        episodeId: ep.id,
        name: ep.name,
      });
    }

    const seasons: SeasonProgress[] = Array.from(seasonMap.entries())
      .map(([seasonNumber, episodes]) => ({
        seasonNumber,
        totalEpisodes: episodes.length,
        watchedEpisodes: episodes.filter((ep) => ep.watched).length,
        episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber),
      }))
      .sort((a, b) => a.seasonNumber - b.seasonNumber);

    result.push({
      series,
      totalEpisodes: progress.totalEpisodes,
      watchedEpisodes: progress.watchedEpisodes,
      percentComplete: Math.round(progress.percentComplete * 10) / 10,
      seasons,
    });
  }

  return result;
};
