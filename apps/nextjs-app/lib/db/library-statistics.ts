import "server-only";

import {
  db,
  isCurrentLibrary,
  items,
  libraries,
  mediaSources,
  sessions,
  users,
} from "@streamystats/database";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  max,
  type SQL,
  type SQLWrapper,
  sql,
  sum,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  buildItemLibraryCondition,
  getStatisticsExclusions,
} from "./exclusions";
import { type ItemSummary, itemSummaryColumns } from "./row-columns";

const FOLDER_TYPES = ["Series", "Season"];

// Type definitions for library statistics
export interface AggregatedLibraryStatistics {
  movies_count: number;
  episodes_count: number;
  series_count: number;
  libraries_count: number;
  users_count: number;
  total_items: number;
  total_watch_time: number;
  total_play_count: number;
}

// Type definitions for item watch statistics
export interface ItemWatchStats {
  item_id: string;
  item: ItemSummary;
  total_watch_time: number;
  watch_count: number;
  unique_viewers: number;
  last_watched?: string | null;
  first_watched?: string | null;
}

export interface ItemWatchStatsResponse {
  data: ItemWatchStats[];
  page: number;
  per_page: number;
  total_pages: number;
  total_items: number;
}

/**
 * Get aggregated library statistics for a server
 */
export const getAggregatedLibraryStatistics = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId?: string;
}): Promise<AggregatedLibraryStatistics> => {
  // Get exclusion settings
  const {
    itemLibraryExclusion,
    usersTableExclusion,
    librariesTableExclusion,
    userExclusion,
  } = await getStatisticsExclusions(serverId, userId);

  // Build item conditions (excluding soft-deleted items and excluded libraries)
  const itemConditions: SQL[] = [
    eq(items.serverId, serverId),
    isNull(items.deletedAt),
  ];
  if (itemLibraryExclusion) {
    itemConditions.push(itemLibraryExclusion);
  }

  // Get counts by item type (excluding soft-deleted items and excluded libraries)
  const itemCounts = await db
    .select({
      type: items.type,
      count: count(items.id),
    })
    .from(items)
    .where(and(...itemConditions))
    .groupBy(items.type);

  // Build library conditions
  const libraryConditions: SQL[] = [
    eq(libraries.serverId, serverId),
    isCurrentLibrary,
  ];
  if (librariesTableExclusion) {
    libraryConditions.push(librariesTableExclusion);
  }

  // Get library count (excluding excluded libraries)
  const libraryCount = await db
    .select({ count: count(libraries.id) })
    .from(libraries)
    .where(and(...libraryConditions))
    .then((result: { count: number }[]) => result[0]?.count || 0);

  // Build user conditions
  const userConditions: SQL[] = [eq(users.serverId, serverId)];
  if (usersTableExclusion) {
    userConditions.push(usersTableExclusion);
  }

  // Get user count (excluding excluded users)
  const userCount = await db
    .select({ count: count(users.id) })
    .from(users)
    .where(and(...userConditions))
    .then((result: { count: number }[]) => result[0]?.count || 0);

  // Build session conditions
  const sessionConditions: SQL[] = [eq(sessions.serverId, serverId)];
  if (userExclusion) {
    sessionConditions.push(userExclusion);
  }

  // Get total watch stats (excluding excluded users)
  const watchStats = await db
    .select({
      totalWatchTime: sum(sessions.playDuration),
      totalPlayCount: count(sessions.id),
    })
    .from(sessions)
    .where(and(...sessionConditions))
    .then(
      (result: { totalWatchTime: string | null; totalPlayCount: number }[]) => {
        const row = result[0];
        return {
          totalWatchTime: Number(row?.totalWatchTime || 0),
          totalPlayCount: row?.totalPlayCount || 0,
        };
      },
    );

  // Process item counts
  const moviesCount =
    itemCounts.find((item) => item.type === "Movie")?.count || 0;
  const episodesCount =
    itemCounts.find((item) => item.type === "Episode")?.count || 0;
  const seriesCount =
    itemCounts.find((item) => item.type === "Series")?.count || 0;
  const totalItems = itemCounts.reduce((sum, item) => sum + item.count, 0);

  return {
    movies_count: moviesCount,
    episodes_count: episodesCount,
    series_count: seriesCount,
    libraries_count: libraryCount,
    users_count: userCount,
    total_items: totalItems,
    total_watch_time: Number(watchStats.totalWatchTime || 0),
    total_play_count: Number(watchStats.totalPlayCount || 0),
  };
};

// Drizzle refers to these by their bare alias, so two sets in one query need a
// prefix to tell them apart.
const buildPlayTotals = (prefix: "item" | "folder") => ({
  watchTime: sql<string | null>`SUM(${sessions.playDuration})`.as(
    `${prefix}_watch_time`,
  ),
  watchCount: sql<string>`COUNT(*)`.as(`${prefix}_watch_count`),
  uniqueViewers: sql<string>`COUNT(DISTINCT ${sessions.userId})`.as(
    `${prefix}_unique_viewers`,
  ),
  firstWatched: sql<string | null>`MIN(${sessions.startTime})`.as(
    `${prefix}_first_watched`,
  ),
  lastWatched: sql<string | null>`MAX(${sessions.startTime})`.as(
    `${prefix}_last_watched`,
  ),
});

/**
 * Add up the plays of a server's items, to join to a query on items. Jellyfin
 * only plays episodes, never a series or season itself, so folderPlays credits
 * each play to the episode's series and to its season, the way
 * getPlayedItemIds does for one item.
 *
 * Plays are added up before they meet the wide item rows. itemFilter, a
 * condition on items, keeps that to the plays those items need: without it a
 * search with a few hits would add up every play on the server.
 */
function getPlaysPerItem({
  serverId,
  itemFilter,
}: {
  serverId: number;
  itemFilter?: SQL;
}) {
  const itemPlays = db
    .select({ itemId: sessions.itemId, ...buildPlayTotals("item") })
    .from(sessions)
    .where(
      and(
        eq(sessions.serverId, serverId),
        isNotNull(sessions.itemId),
        itemFilter &&
          inArray(
            sessions.itemId,
            db.select({ id: items.id }).from(items).where(itemFilter),
          ),
      ),
    )
    .groupBy(sessions.itemId)
    .as("item_plays");

  const episodes = alias(items, "episodes");
  const folderPlays = db
    .select({
      // Each grouping set leaves the other one's column null
      folderId:
        sql<string>`COALESCE(${episodes.seriesId}, ${episodes.seasonId})`.as(
          "folder_id",
        ),
      ...buildPlayTotals("folder"),
    })
    .from(sessions)
    .innerJoin(
      episodes,
      and(
        eq(episodes.serverId, sessions.serverId),
        eq(episodes.id, sessions.itemId),
      ),
    )
    .where(
      and(
        eq(sessions.serverId, serverId),
        eq(episodes.type, "Episode"),
        isNotNull(episodes.seriesId),
        // Seasons go by their series too: seasonId has no index, seriesId does
        itemFilter &&
          inArray(
            episodes.seriesId,
            db
              .select({
                id: sql<string>`CASE ${items.type} WHEN 'Series' THEN ${items.id} ELSE ${items.seriesId} END`,
              })
              .from(items)
              .where(and(itemFilter, inArray(items.type, FOLDER_TYPES))),
          ),
      ),
    )
    .groupBy(
      sql`GROUPING SETS ((${episodes.seriesId}), (${episodes.seasonId}))`,
    )
    .as("folder_plays");

  const total = (name: keyof ReturnType<typeof buildPlayTotals>) =>
    sql<
      string | null
    >`CASE WHEN ${inArray(items.type, FOLDER_TYPES)} THEN ${folderPlays[name]} ELSE ${itemPlays[name]} END`;

  return { itemPlays, folderPlays, total };
}

/**
 * Get library items with watch statistics
 */
export const getLibraryItemsWithStats = async ({
  serverId,
  userId,
  page,
  sortOrder,
  sortBy,
  type,
  search,
  libraryIds,
}: {
  serverId: number;
  userId?: string;
  page?: string;
  sortOrder?: string;
  sortBy?: string;
  type?: "Movie" | "Episode" | "Series";
  search?: string;
  libraryIds?: string;
}): Promise<ItemWatchStatsResponse> => {
  // Get exclusion settings
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    userId,
  );

  const currentPage = Math.max(1, Number(page) || 1);
  const perPage = 20;
  const offset = (currentPage - 1) * perPage;

  // Build base query conditions (excluding soft-deleted items and excluded libraries)
  const conditions: SQL[] = [
    eq(items.serverId, serverId),
    isNull(items.deletedAt),
  ];

  // Add library exclusion filter
  if (itemLibraryExclusion) {
    conditions.push(itemLibraryExclusion);
  }

  const unfilteredCount = conditions.length;

  // Add type filter
  if (type) {
    conditions.push(eq(items.type, type));
  }

  // Add search filter
  if (search?.trim()) {
    conditions.push(ilike(items.name, `%${search.trim()}%`));
  }

  // Add library filter
  if (libraryIds?.trim()) {
    const libraryIdArray = libraryIds.split(",").filter((id) => id.trim());
    if (libraryIdArray.length > 0) {
      const inLibraries = buildItemLibraryCondition((column) =>
        inArray(column, libraryIdArray),
      );
      if (inLibraries) conditions.push(inLibraries);
    }
  }

  const where = and(...conditions);
  // Without a filter nearly every play counts, and checking each costs more
  // than it saves
  const isFiltered = conditions.length > unfilteredCount;

  // Items without a value come last in both directions, and the ID keeps ties
  // in one order so that pages neither skip nor repeat rows.
  const orderBy = (value: SQLWrapper, direction = sortOrder) => [
    direction === "desc"
      ? sql`${value} DESC NULLS LAST`
      : sql`${value} ASC NULLS LAST`,
    asc(items.id),
  ];

  const getPageIdsByColumn = (value: SQLWrapper) =>
    db
      .select({ id: items.id })
      .from(items)
      .where(where)
      .orderBy(...orderBy(value))
      .limit(perPage)
      .offset(offset);

  const getPageIdsByPlays = (
    name: "watchTime" | "watchCount",
    direction = sortOrder,
  ) => {
    const { itemPlays, folderPlays, total } = getPlaysPerItem({
      serverId,
      itemFilter: isFiltered ? where : undefined,
    });
    return db
      .select({ id: items.id })
      .from(items)
      .leftJoin(itemPlays, eq(itemPlays.itemId, items.id))
      .leftJoin(folderPlays, eq(folderPlays.folderId, items.id))
      .where(where)
      .orderBy(...orderBy(sql`COALESCE(${total(name)}, 0)`, direction))
      .limit(perPage)
      .offset(offset);
  };

  const getPageIds = () => {
    switch (sortBy) {
      case "name":
        return getPageIdsByColumn(items.name);
      case "total_watch_time":
        return getPageIdsByPlays("watchTime");
      case "watch_count":
        return getPageIdsByPlays("watchCount");
      case "official_rating":
        return getPageIdsByColumn(items.officialRating);
      case "community_rating":
        return getPageIdsByColumn(items.communityRating);
      case "runtime":
        return getPageIdsByColumn(items.runtimeTicks);
      case "genres":
        // An empty list shows as "-" in the table, like a missing one
        return getPageIdsByColumn(
          sql`NULLIF(array_to_string(${items.genres}, ', '), '')`,
        );
      default:
        return getPageIdsByPlays("watchTime", "desc");
    }
  };

  const [pageRows, totals] = await Promise.all([
    getPageIds(),
    db.select({ count: count() }).from(items).where(where),
  ]);
  const pageIds = pageRows.map((row) => row.id);
  const totalCount = totals[0]?.count ?? 0;

  const onPage = and(eq(items.serverId, serverId), inArray(items.id, pageIds));
  const { itemPlays, folderPlays, total } = getPlaysPerItem({
    serverId,
    itemFilter: onPage,
  });
  const results = await db
    .select({
      item: itemSummaryColumns,
      totalWatchTime: total("watchTime"),
      watchCount: total("watchCount"),
      uniqueViewers: total("uniqueViewers"),
      firstWatched: total("firstWatched"),
      lastWatched: total("lastWatched"),
    })
    .from(items)
    .leftJoin(itemPlays, eq(itemPlays.itemId, items.id))
    .leftJoin(folderPlays, eq(folderPlays.folderId, items.id))
    .where(onPage);

  const position = new Map(pageIds.map((id, index) => [id, index]));
  const data: ItemWatchStats[] = results
    .map((row) => ({
      item_id: row.item.id,
      item: row.item,
      total_watch_time: Number(row.totalWatchTime ?? 0),
      watch_count: Number(row.watchCount ?? 0),
      unique_viewers: Number(row.uniqueViewers ?? 0),
      first_watched: row.firstWatched,
      last_watched: row.lastWatched,
    }))
    .sort(
      (a, b) => (position.get(a.item_id) ?? 0) - (position.get(b.item_id) ?? 0),
    );

  return {
    data,
    page: currentPage,
    per_page: perPage,
    total_pages: Math.ceil(totalCount / perPage),
    total_items: totalCount,
  };
};

// Type definition for per-library statistics
export interface PerLibraryStatistics {
  libraryId: string;
  libraryName: string;
  libraryType: string;

  // Content counts
  totalFiles: number;
  moviesCount: number;
  seriesCount: number;
  seasonsCount: number;
  episodesCount: number;

  // Size and time
  totalSizeBytes: number;
  totalRuntimeTicks: number;

  // Playback stats
  totalPlays: number;
  totalPlaybackSeconds: number;

  // Last activity
  lastPlayedItemId: string | null;
  lastPlayedItemName: string | null;
  lastPlayedByUserId: string | null;
  lastPlayedByUserName: string | null;
  lastActivityTime: Date | null;
}

/**
 * Get per-library statistics for a server
 */
export const getPerLibraryStatistics = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId?: string;
}): Promise<PerLibraryStatistics[]> => {
  // Get exclusion settings
  const { librariesTableExclusion, itemLibraryExclusion, userExclusion } =
    await getStatisticsExclusions(serverId, userId);

  // Build library conditions
  const libraryConditions: SQL[] = [
    eq(libraries.serverId, serverId),
    isCurrentLibrary,
  ];
  if (librariesTableExclusion) {
    libraryConditions.push(librariesTableExclusion);
  }

  // Get all libraries for this server
  const serverLibraries = await db
    .select({
      id: libraries.id,
      name: libraries.name,
      type: libraries.type,
    })
    .from(libraries)
    .where(and(...libraryConditions))
    .orderBy(libraries.name);

  if (serverLibraries.length === 0) {
    return [];
  }

  const libraryIds = serverLibraries.map((lib) => lib.id);

  // Build item conditions
  const itemConditions: SQL[] = [
    eq(items.serverId, serverId),
    isNull(items.deletedAt),
    inArray(items.libraryId, libraryIds),
  ];
  if (itemLibraryExclusion) {
    itemConditions.push(itemLibraryExclusion);
  }

  // Query 1: Get item counts and runtime per library, grouped by type
  const itemStats = await db
    .select({
      libraryId: items.libraryId,
      type: items.type,
      count: count(items.id),
      totalRuntime: sum(items.runtimeTicks),
    })
    .from(items)
    .where(and(...itemConditions))
    .groupBy(items.libraryId, items.type);

  // Query 2: Get media source sizes per library
  const sizeStats = await db
    .select({
      libraryId: items.libraryId,
      totalSize: sum(mediaSources.size),
    })
    .from(mediaSources)
    .innerJoin(
      items,
      and(
        eq(mediaSources.itemId, items.id),
        eq(mediaSources.serverId, items.serverId),
      ),
    )
    .where(and(...itemConditions))
    .groupBy(items.libraryId);

  // Build session conditions for playback stats
  const sessionConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    inArray(items.libraryId, libraryIds),
  ];
  if (userExclusion) {
    sessionConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    sessionConditions.push(itemLibraryExclusion);
  }

  // Query 3: Get session stats per library
  const sessionStats = await db
    .select({
      libraryId: items.libraryId,
      totalPlays: count(sessions.id),
      totalPlayback: sum(sessions.playDuration),
      lastActivity: max(sessions.startTime),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...sessionConditions, isNull(items.deletedAt)))
    .groupBy(items.libraryId);

  // Query 4: Get last played item per library using a subquery approach
  const lastPlayedItems = await db
    .selectDistinctOn([items.libraryId], {
      libraryId: items.libraryId,
      itemId: sessions.itemId,
      itemName: sessions.itemName,
      userId: sessions.userId,
      userName: sessions.userName,
      startTime: sessions.startTime,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...sessionConditions, isNull(items.deletedAt)))
    .orderBy(items.libraryId, desc(sessions.startTime));

  // Create maps for efficient lookup
  const itemStatsMap = new Map<
    string,
    { counts: Record<string, number>; runtime: number }
  >();
  for (const stat of itemStats) {
    if (!stat.libraryId) continue;
    const existing = itemStatsMap.get(stat.libraryId) || {
      counts: {},
      runtime: 0,
    };
    existing.counts[stat.type] = stat.count;
    existing.runtime += Number(stat.totalRuntime || 0);
    itemStatsMap.set(stat.libraryId, existing);
  }

  const sizeStatsMap = new Map<string, number>();
  for (const stat of sizeStats) {
    if (!stat.libraryId) continue;
    sizeStatsMap.set(stat.libraryId, Number(stat.totalSize || 0));
  }

  const sessionStatsMap = new Map<
    string,
    { plays: number; playback: number; lastActivity: Date | null }
  >();
  for (const stat of sessionStats) {
    if (!stat.libraryId) continue;
    sessionStatsMap.set(stat.libraryId, {
      plays: stat.totalPlays,
      playback: Number(stat.totalPlayback || 0),
      lastActivity: stat.lastActivity,
    });
  }

  const lastPlayedMap = new Map<
    string,
    {
      itemId: string | null;
      itemName: string | null;
      userId: string | null;
      userName: string | null;
    }
  >();
  for (const item of lastPlayedItems) {
    if (!item.libraryId) continue;
    lastPlayedMap.set(item.libraryId, {
      itemId: item.itemId,
      itemName: item.itemName,
      userId: item.userId,
      userName: item.userName,
    });
  }

  // Combine all data into per-library statistics
  const result: PerLibraryStatistics[] = serverLibraries.map((library) => {
    const itemData = itemStatsMap.get(library.id) || { counts: {}, runtime: 0 };
    const sizeData = sizeStatsMap.get(library.id) || 0;
    const sessionData = sessionStatsMap.get(library.id) || {
      plays: 0,
      playback: 0,
      lastActivity: null,
    };
    const lastPlayed = lastPlayedMap.get(library.id) || {
      itemId: null,
      itemName: null,
      userId: null,
      userName: null,
    };

    const counts = itemData.counts;
    const totalFiles = Object.values(counts).reduce((sum, c) => sum + c, 0);

    return {
      libraryId: library.id,
      libraryName: library.name,
      libraryType: library.type,

      totalFiles,
      moviesCount: counts.Movie || 0,
      seriesCount: counts.Series || 0,
      seasonsCount: counts.Season || 0,
      episodesCount: counts.Episode || 0,

      totalSizeBytes: sizeData,
      totalRuntimeTicks: itemData.runtime,

      totalPlays: sessionData.plays,
      totalPlaybackSeconds: sessionData.playback,

      lastPlayedItemId: lastPlayed.itemId,
      lastPlayedItemName: lastPlayed.itemName,
      lastPlayedByUserId: lastPlayed.userId,
      lastPlayedByUserName: lastPlayed.userName,
      lastActivityTime: sessionData.lastActivity,
    };
  });

  return result;
};
