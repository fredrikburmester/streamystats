"use cache";

import "server-only";

import {
  db,
  itemPeople,
  items,
  people,
  sessions,
  users,
} from "@streamystats/database";
import { fromZonedTime } from "date-fns-tz";
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lte,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { creditedItemId } from "./episode-credits";
import { getStatisticsExclusions } from "./exclusions";
import { genresOrSeriesGenres } from "./item-genres";
import { countWatches } from "./rewatches";
import { type ItemSummary, itemSummaryColumns } from "./row-columns";
import { atTimezone, getServerTimezone } from "./server-time";
import { cacheLifeForViewer } from "./viewer-cache";

// =============================================================================
// Types
// =============================================================================

export interface WrappedParams {
  serverId: number;
  userId: string;
  year: number;
  /** Undefined for admins, who see every library. */
  viewerUserId: string | undefined;
}

export interface WrappedOverview {
  totalPlays: number;
  totalWatchTimeSeconds: number;
  totalHoursWatched: number;
  uniqueItemsWatched: number;
  totalDaysWithActivity: number;
  firstWatch: {
    itemId: string;
    itemName: string;
    itemType: string;
    timestamp: string;
    primaryImageTag: string | null;
    seriesName: string | null;
    productionYear: number | null;
    genres: string[] | null;
  } | null;
  lastWatch: {
    itemId: string;
    itemName: string;
    itemType: string;
    timestamp: string;
    primaryImageTag: string | null;
    seriesName: string | null;
    productionYear: number | null;
    genres: string[] | null;
  } | null;
}

export interface ItemWithStats extends ItemSummary {
  totalPlayCount: number;
  totalPlayDuration: number;
}

export interface WrappedTopItems {
  movies: ItemWithStats[];
  series: ItemWithStats[];
}

export interface GenreStats {
  genre: string;
  watchTimeSeconds: number;
  playCount: number;
  percentageOfTotal: number;
}

export interface WrappedGenres {
  topGenres: GenreStats[];
  totalGenresExplored: number;
}

export interface PersonStats {
  id: string;
  name: string;
  primaryImageTag: string | null;
  type: "Actor" | "Director" | "Writer";
  totalWatchTime: number;
  totalPlayCount: number;
  itemCount: number;
}

export interface WrappedPeopleStats {
  topActors: PersonStats[];
  topDirectors: PersonStats[];
}

export interface DayActivity {
  date: string;
  watchTimeSeconds: number;
  playCount: number;
}

export interface HourlyPattern {
  hour: number;
  watchTimeSeconds: number;
  playCount: number;
}

export interface WeekdayPattern {
  day: string;
  dayIndex: number;
  watchTimeSeconds: number;
  playCount: number;
}

export interface MonthlyTotal {
  month: number;
  monthName: string;
  watchTimeSeconds: number;
  playCount: number;
}

export interface WrappedActivityPatterns {
  calendarHeatmap: DayActivity[];
  hourlyPatterns: HourlyPattern[];
  weekdayPatterns: WeekdayPattern[];
  monthlyTotals: MonthlyTotal[];
  peakHour: number;
  peakWeekday: string;
  peakMonth: number;
  longestStreak: number;
}

export interface TypeBreakdown {
  movie: {
    watchTimeSeconds: number;
    playCount: number;
    percentage: number;
  };
  episode: {
    watchTimeSeconds: number;
    playCount: number;
    percentage: number;
  };
  total: {
    watchTimeSeconds: number;
    playCount: number;
  };
}

export interface RewatchStats {
  mostRewatchedItem: {
    itemId: string;
    itemName: string;
    itemType: string;
    rewatchCount: number;
    primaryImageTag: string | null;
    seriesName: string | null;
    productionYear: number | null;
  } | null;
  totalRewatches: number;
  rewatchPercentage: number;
  topRewatchedItems: Array<{
    itemId: string;
    itemName: string;
    itemType: string;
    playCount: number;
    totalWatchTimeSeconds: number;
    primaryImageTag: string | null;
    seriesName: string | null;
    productionYear: number | null;
  }>;
}

export interface GenrePercentile {
  genre: string;
  userWatchTimeSeconds: number;
  serverAverageSeconds: number;
  percentile: number;
  isTopGenreForUser: boolean;
}

export interface WrappedData {
  year: number;
  userId: string;
  userName: string;
  generatedAt: string;
  overview: WrappedOverview;
  topItems: WrappedTopItems;
  genres: WrappedGenres;
  people: WrappedPeopleStats;
  activityPatterns: WrappedActivityPatterns;
  typeBreakdown: TypeBreakdown;
  rewatchStats: RewatchStats;
  genrePercentiles: GenrePercentile[];
}

// =============================================================================
// Helper Functions
// =============================================================================

/** The year as it runs in the server's time zone. */
function getYearDateRange(
  year: number,
  timezone: string,
): { start: Date; end: Date } {
  return {
    start: fromZonedTime(`${year}-01-01T00:00:00.000`, timezone),
    end: fromZonedTime(`${year}-12-31T23:59:59.999`, timezone),
  };
}

function getCacheLifeForYear(year: number): void {
  const currentYear = new Date().getFullYear();
  if (year < currentYear) {
    cacheLife("days");
  } else {
    cacheLife("hours");
  }
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

// =============================================================================
// Query Functions
// =============================================================================

export async function getWrappedOverview(
  params: WrappedParams,
): Promise<WrappedOverview> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-overview-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);
  const startedAt = atTimezone(sessions.startTime, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  // Get aggregate stats
  const [statsResult] = await db
    .select({
      totalPlays: count(sessions.id),
      totalWatchTimeSeconds: sum(sessions.playDuration),
      uniqueItems: countDistinct(sessions.itemId),
      daysWithActivity: sql<number>`COUNT(DISTINCT DATE(${startedAt}))`,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions));

  // Get first watch
  const [firstWatchResult] = await db
    .select({
      itemId: sessions.itemId,
      itemName: items.name,
      itemType: items.type,
      timestamp: sessions.startTime,
      primaryImageTag: items.primaryImageTag,
      seriesName: items.seriesName,
      seriesId: items.seriesId,
      productionYear: items.productionYear,
      genres: items.genres,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .orderBy(asc(sessions.startTime))
    .limit(1);

  // Get last watch
  const [lastWatchResult] = await db
    .select({
      itemId: sessions.itemId,
      itemName: items.name,
      itemType: items.type,
      timestamp: sessions.startTime,
      primaryImageTag: items.primaryImageTag,
      seriesName: items.seriesName,
      seriesId: items.seriesId,
      productionYear: items.productionYear,
      genres: items.genres,
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .orderBy(desc(sessions.startTime))
    .limit(1);

  let firstWatchGenres = firstWatchResult?.genres;
  let lastWatchGenres = lastWatchResult?.genres;

  if (
    firstWatchResult?.seriesId &&
    (!firstWatchGenres || firstWatchGenres.length === 0)
  ) {
    const [seriesResult] = await db
      .select({ genres: items.genres })
      .from(items)
      .where(
        and(
          eq(items.id, firstWatchResult.seriesId),
          eq(items.serverId, Number(serverId)),
        ),
      )
      .limit(1);
    firstWatchGenres = seriesResult?.genres ?? null;
  }

  if (
    lastWatchResult?.seriesId &&
    (!lastWatchGenres || lastWatchGenres.length === 0)
  ) {
    const [seriesResult] = await db
      .select({ genres: items.genres })
      .from(items)
      .where(
        and(
          eq(items.id, lastWatchResult.seriesId),
          eq(items.serverId, Number(serverId)),
        ),
      )
      .limit(1);
    lastWatchGenres = seriesResult?.genres ?? null;
  }

  const totalWatchTimeSeconds = Number(statsResult?.totalWatchTimeSeconds ?? 0);

  return {
    totalPlays: statsResult?.totalPlays ?? 0,
    totalWatchTimeSeconds,
    totalHoursWatched: Math.round(totalWatchTimeSeconds / 3600),
    uniqueItemsWatched: statsResult?.uniqueItems ?? 0,
    totalDaysWithActivity: statsResult?.daysWithActivity ?? 0,
    firstWatch: firstWatchResult?.itemId
      ? {
          itemId: firstWatchResult.itemId,
          itemName: firstWatchResult.itemName,
          itemType: firstWatchResult.itemType,
          timestamp: firstWatchResult.timestamp?.toISOString() ?? "",
          primaryImageTag: firstWatchResult.primaryImageTag,
          seriesName: firstWatchResult.seriesName,
          productionYear: firstWatchResult.productionYear,
          genres: firstWatchGenres,
        }
      : null,
    lastWatch: lastWatchResult?.itemId
      ? {
          itemId: lastWatchResult.itemId,
          itemName: lastWatchResult.itemName,
          itemType: lastWatchResult.itemType,
          timestamp: lastWatchResult.timestamp?.toISOString() ?? "",
          primaryImageTag: lastWatchResult.primaryImageTag,
          seriesName: lastWatchResult.seriesName,
          productionYear: lastWatchResult.productionYear,
          genres: lastWatchGenres,
        }
      : null,
  };
}

export async function getWrappedTopItems(
  params: WrappedParams,
  limit = 10,
): Promise<WrappedTopItems> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-top-items-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) {
    whereConditions.push(userExclusion);
  }

  // Get session stats grouped by item
  const rawSessionStats = await db
    .select({
      itemId: sessions.itemId,
      totalPlayCount: count(sessions.id),
      totalPlayDuration: sum(sessions.playDuration),
    })
    .from(sessions)
    .where(and(...whereConditions))
    .groupBy(sessions.itemId)
    .orderBy(desc(sum(sessions.playDuration)));

  const sessionStats = rawSessionStats
    .map((stat) => ({
      itemId: stat.itemId ?? "",
      totalPlayCount: stat.totalPlayCount,
      totalPlayDuration: Number(stat.totalPlayDuration ?? 0),
    }))
    .filter((stat) => stat.itemId);

  // Fetch all items
  const itemIds = sessionStats.map((stat) => stat.itemId);
  const itemConditions: SQL[] = [
    eq(items.serverId, Number(serverId)),
    inArray(items.id, itemIds),
  ];
  if (itemLibraryExclusion) {
    itemConditions.push(itemLibraryExclusion);
  }

  const itemsData =
    itemIds.length > 0
      ? await db
          .select(itemSummaryColumns)
          .from(items)
          .where(and(...itemConditions))
      : [];

  const itemsMap = new Map(itemsData.map((item) => [item.id, item]));

  // Combine stats with item data
  const itemsWithStats: ItemWithStats[] = sessionStats
    .map((stat) => {
      const item = itemsMap.get(stat.itemId);
      if (!item) return null;
      return {
        ...item,
        totalPlayCount: stat.totalPlayCount,
        totalPlayDuration: stat.totalPlayDuration,
      };
    })
    .filter((item): item is ItemWithStats => item !== null);

  // Group movies and episodes
  const movies: ItemWithStats[] = [];
  const episodesBySeriesId = new Map<string, ItemWithStats[]>();

  for (const item of itemsWithStats) {
    if (item.type === "Movie") {
      movies.push(item);
    } else if (item.type === "Episode" && item.seriesId) {
      if (!episodesBySeriesId.has(item.seriesId)) {
        episodesBySeriesId.set(item.seriesId, []);
      }
      episodesBySeriesId.get(item.seriesId)?.push(item);
    }
  }

  // Aggregate series stats from episodes
  const seriesStatsMap = new Map<
    string,
    { totalPlayCount: number; totalPlayDuration: number }
  >();

  for (const [seriesId, episodes] of episodesBySeriesId) {
    const totalPlayCount = episodes.reduce(
      (sum, ep) => sum + ep.totalPlayCount,
      0,
    );
    const totalPlayDuration = episodes.reduce(
      (sum, ep) => sum + ep.totalPlayDuration,
      0,
    );
    seriesStatsMap.set(seriesId, { totalPlayCount, totalPlayDuration });
  }

  // Get series items
  const series: ItemWithStats[] = [];
  if (seriesStatsMap.size > 0) {
    const seriesIds = Array.from(seriesStatsMap.keys());
    const seriesItems = await db
      .select(itemSummaryColumns)
      .from(items)
      .where(
        and(
          eq(items.serverId, Number(serverId)),
          inArray(items.id, seriesIds),
          eq(items.type, "Series"),
          // A series can be hidden while an episode of it isn't
          itemLibraryExclusion,
        ),
      );

    for (const seriesItem of seriesItems) {
      const stats = seriesStatsMap.get(seriesItem.id);
      if (stats) {
        series.push({
          ...seriesItem,
          totalPlayCount: stats.totalPlayCount,
          totalPlayDuration: stats.totalPlayDuration,
        });
      }
    }
  }

  // Sort and limit
  movies.sort((a, b) => b.totalPlayDuration - a.totalPlayDuration);
  series.sort((a, b) => b.totalPlayDuration - a.totalPlayDuration);

  return {
    movies: movies.slice(0, limit),
    series: series.slice(0, limit),
  };
}

export async function getWrappedGenreStats(
  params: WrappedParams,
): Promise<WrappedGenres> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(`wrapped-genres-${params.serverId}-${params.userId}-${params.year}`);

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  // Get genre stats using unnest
  const genreStats = await db
    .select({
      genre: sql<string>`unnest(${genresOrSeriesGenres})`.as("genre"),
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`unnest(${genresOrSeriesGenres})`)
    .orderBy(desc(sum(sessions.playDuration)));

  // Calculate total for percentages
  const totalWatchTime = genreStats.reduce(
    (sum, g) => sum + Number(g.watchTimeSeconds ?? 0),
    0,
  );

  const topGenres: GenreStats[] = genreStats.slice(0, 10).map((g) => ({
    genre: g.genre,
    watchTimeSeconds: Number(g.watchTimeSeconds ?? 0),
    playCount: g.playCount,
    percentageOfTotal:
      totalWatchTime > 0
        ? Math.round((Number(g.watchTimeSeconds ?? 0) / totalWatchTime) * 100)
        : 0,
  }));

  return {
    topGenres,
    totalGenresExplored: genreStats.length,
  };
}

export async function getWrappedPeopleStats(
  params: WrappedParams,
  limit = 10,
): Promise<WrappedPeopleStats> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(`wrapped-people-${params.serverId}-${params.userId}-${params.year}`);

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  async function getTopPeopleByType(
    personType: "Actor" | "Director",
  ): Promise<PersonStats[]> {
    const results: PersonStats[] = [];

    // Movie stats
    const movieConditions: SQL[] = [
      eq(sessions.serverId, serverId),
      eq(sessions.userId, userId),
      gte(sessions.startTime, start),
      lte(sessions.startTime, end),
      isNotNull(sessions.itemId),
      eq(items.type, "Movie"),
      eq(itemPeople.type, personType),
    ];

    if (userExclusion) movieConditions.push(userExclusion);
    if (itemLibraryExclusion) movieConditions.push(itemLibraryExclusion);

    const movieStats = await db
      .select({
        personId: people.id,
        personName: people.name,
        primaryImageTag: people.primaryImageTag,
        totalWatchTime: sum(sessions.playDuration),
        totalPlayCount: count(sessions.id),
        itemCount: countDistinct(items.id),
      })
      .from(sessions)
      .innerJoin(
        items,
        and(
          eq(sessions.itemId, items.id),
          eq(sessions.serverId, items.serverId),
        ),
      )
      .innerJoin(
        itemPeople,
        and(
          eq(items.id, itemPeople.itemId),
          eq(items.serverId, itemPeople.serverId),
        ),
      )
      .innerJoin(
        people,
        and(
          eq(itemPeople.personId, people.id),
          eq(itemPeople.serverId, people.serverId),
        ),
      )
      .where(and(...movieConditions))
      .groupBy(people.id, people.name, people.primaryImageTag, people.serverId)
      .orderBy(desc(sum(sessions.playDuration)))
      .limit(limit);

    for (const stat of movieStats) {
      results.push({
        id: stat.personId,
        name: stat.personName,
        primaryImageTag: stat.primaryImageTag,
        type: personType,
        totalWatchTime: Number(stat.totalWatchTime ?? 0),
        totalPlayCount: stat.totalPlayCount,
        itemCount: Number(stat.itemCount),
      });
    }

    // Series stats
    const seriesConditions: SQL[] = [
      eq(sessions.serverId, serverId),
      eq(sessions.userId, userId),
      gte(sessions.startTime, start),
      lte(sessions.startTime, end),
      isNotNull(sessions.itemId),
      eq(items.type, "Episode"),
      isNotNull(items.seriesId),
      eq(itemPeople.type, personType),
    ];

    if (userExclusion) seriesConditions.push(userExclusion);
    if (itemLibraryExclusion) seriesConditions.push(itemLibraryExclusion);

    const seriesStats = await db
      .select({
        personId: people.id,
        personName: people.name,
        primaryImageTag: people.primaryImageTag,
        totalWatchTime: sum(sessions.playDuration),
        totalPlayCount: count(sessions.id),
        itemCount: countDistinct(items.seriesId),
      })
      .from(sessions)
      .innerJoin(
        items,
        and(
          eq(sessions.itemId, items.id),
          eq(sessions.serverId, items.serverId),
        ),
      )
      .innerJoin(
        itemPeople,
        and(
          eq(itemPeople.itemId, creditedItemId),
          eq(items.serverId, itemPeople.serverId),
        ),
      )
      .innerJoin(
        people,
        and(
          eq(itemPeople.personId, people.id),
          eq(itemPeople.serverId, people.serverId),
        ),
      )
      .where(and(...seriesConditions))
      .groupBy(people.id, people.name, people.primaryImageTag, people.serverId)
      .orderBy(desc(sum(sessions.playDuration)))
      .limit(limit);

    // Merge series stats with movie stats
    for (const stat of seriesStats) {
      const existing = results.find((r) => r.id === stat.personId);
      if (existing) {
        existing.totalWatchTime += Number(stat.totalWatchTime ?? 0);
        existing.totalPlayCount += stat.totalPlayCount;
        existing.itemCount += Number(stat.itemCount);
      } else {
        results.push({
          id: stat.personId,
          name: stat.personName,
          primaryImageTag: stat.primaryImageTag,
          type: personType,
          totalWatchTime: Number(stat.totalWatchTime ?? 0),
          totalPlayCount: stat.totalPlayCount,
          itemCount: Number(stat.itemCount),
        });
      }
    }

    // Sort and limit
    results.sort((a, b) => b.totalWatchTime - a.totalWatchTime);
    return results.slice(0, limit);
  }

  const [topActors, topDirectors] = await Promise.all([
    getTopPeopleByType("Actor"),
    getTopPeopleByType("Director"),
  ]);

  return { topActors, topDirectors };
}

export async function getWrappedActivityPatterns(
  params: WrappedParams,
): Promise<WrappedActivityPatterns> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-activity-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);
  const startedAt = atTimezone(sessions.startTime, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) whereConditions.push(userExclusion);
  if (itemLibraryExclusion) whereConditions.push(itemLibraryExclusion);

  // Calendar heatmap - daily activity
  const dailyStats = await db
    .select({
      date: sql<string>`DATE(${startedAt})`.as("date"),
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`DATE(${startedAt})`)
    .orderBy(sql`DATE(${startedAt})`);

  const calendarHeatmap: DayActivity[] = dailyStats.map((d) => ({
    date: d.date,
    watchTimeSeconds: Number(d.watchTimeSeconds ?? 0),
    playCount: d.playCount,
  }));

  // Hourly patterns
  const hourlyStats = await db
    .select({
      hour: sql<number>`EXTRACT(HOUR FROM ${startedAt})`.as("hour"),
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`EXTRACT(HOUR FROM ${startedAt})`)
    .orderBy(sql`EXTRACT(HOUR FROM ${startedAt})`);

  const hourlyPatterns: HourlyPattern[] = [];
  for (let h = 0; h < 24; h++) {
    const stat = hourlyStats.find((s) => Number(s.hour) === h);
    hourlyPatterns.push({
      hour: h,
      watchTimeSeconds: Number(stat?.watchTimeSeconds ?? 0),
      playCount: stat?.playCount ?? 0,
    });
  }

  // Weekday patterns
  const weekdayStats = await db
    .select({
      dayIndex: sql<number>`EXTRACT(DOW FROM ${startedAt})`.as("dayIndex"),
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`EXTRACT(DOW FROM ${startedAt})`)
    .orderBy(sql`EXTRACT(DOW FROM ${startedAt})`);

  const weekdayPatterns: WeekdayPattern[] = WEEKDAY_NAMES.map((day, index) => {
    // Convert from Monday-first index to PostgreSQL DOW (0=Sunday, 1=Monday, etc.)
    const dbDowIndex = index === 6 ? 0 : index + 1;
    const stat = weekdayStats.find((s) => Number(s.dayIndex) === dbDowIndex);
    return {
      day,
      dayIndex: index,
      watchTimeSeconds: Number(stat?.watchTimeSeconds ?? 0),
      playCount: stat?.playCount ?? 0,
    };
  });

  // Monthly totals
  const monthlyStats = await db
    .select({
      month: sql<number>`EXTRACT(MONTH FROM ${startedAt})`.as("month"),
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(sql`EXTRACT(MONTH FROM ${startedAt})`)
    .orderBy(sql`EXTRACT(MONTH FROM ${startedAt})`);

  const monthlyTotals: MonthlyTotal[] = MONTH_NAMES.map((monthName, index) => {
    const month = index + 1;
    const stat = monthlyStats.find((s) => Number(s.month) === month);
    return {
      month,
      monthName,
      watchTimeSeconds: Number(stat?.watchTimeSeconds ?? 0),
      playCount: stat?.playCount ?? 0,
    };
  });

  // Calculate peaks
  const peakHourStat = hourlyPatterns.reduce((max, h) =>
    h.watchTimeSeconds > max.watchTimeSeconds ? h : max,
  );
  const peakWeekdayStat = weekdayPatterns.reduce((max, w) =>
    w.watchTimeSeconds > max.watchTimeSeconds ? w : max,
  );
  const peakMonthStat = monthlyTotals.reduce((max, m) =>
    m.watchTimeSeconds > max.watchTimeSeconds ? m : max,
  );
  const mostActiveDay = calendarHeatmap.reduce<DayActivity | null>(
    (max, d) => (!max || d.watchTimeSeconds > max.watchTimeSeconds ? d : max),
    null,
  );

  // Calculate longest streak
  let longestStreak = 0;
  let currentStreak = 0;
  const sortedDates = calendarHeatmap
    .map((d) => d.date)
    .sort((a, b) => a.localeCompare(b));

  for (let i = 0; i < sortedDates.length; i++) {
    if (i === 0) {
      currentStreak = 1;
    } else {
      const prevDate = new Date(sortedDates[i - 1]);
      const currDate = new Date(sortedDates[i]);
      const diffDays = Math.round(
        (currDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24),
      );
      if (diffDays === 1) {
        currentStreak++;
      } else {
        currentStreak = 1;
      }
    }
    longestStreak = Math.max(longestStreak, currentStreak);
  }

  return {
    calendarHeatmap,
    hourlyPatterns,
    weekdayPatterns,
    monthlyTotals,
    peakHour: peakHourStat.hour,
    peakWeekday: peakWeekdayStat.day,
    peakMonth: peakMonthStat.month,
    longestStreak,
  };
}

export async function getWrappedTypeBreakdown(
  params: WrappedParams,
): Promise<TypeBreakdown> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-type-breakdown-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) whereConditions.push(userExclusion);
  if (itemLibraryExclusion) whereConditions.push(itemLibraryExclusion);

  const typeStats = await db
    .select({
      type: items.type,
      watchTimeSeconds: sum(sessions.playDuration),
      playCount: count(sessions.id),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(items.type);

  const movieStats = typeStats.find((t) => t.type === "Movie");
  const episodeStats = typeStats.find((t) => t.type === "Episode");

  const movieTime = Number(movieStats?.watchTimeSeconds ?? 0);
  const episodeTime = Number(episodeStats?.watchTimeSeconds ?? 0);
  const totalTime = movieTime + episodeTime;

  return {
    movie: {
      watchTimeSeconds: movieTime,
      playCount: movieStats?.playCount ?? 0,
      percentage: totalTime > 0 ? Math.round((movieTime / totalTime) * 100) : 0,
    },
    episode: {
      watchTimeSeconds: episodeTime,
      playCount: episodeStats?.playCount ?? 0,
      percentage:
        totalTime > 0 ? Math.round((episodeTime / totalTime) * 100) : 0,
    },
    total: {
      watchTimeSeconds: totalTime,
      playCount: (movieStats?.playCount ?? 0) + (episodeStats?.playCount ?? 0),
    },
  };
}

export async function getWrappedRewatchStats(
  params: WrappedParams,
): Promise<RewatchStats> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-rewatch-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (userExclusion) whereConditions.push(userExclusion);
  if (itemLibraryExclusion) whereConditions.push(itemLibraryExclusion);

  const watchedItems = await db
    .select({
      itemId: sessions.itemId,
      itemName: items.name,
      itemType: items.type,
      primaryImageTag: items.primaryImageTag,
      seriesName: items.seriesName,
      productionYear: items.productionYear,
      runtimeTicks: items.runtimeTicks,
      finishedPlays: sql<number>`COUNT(*) FILTER (WHERE ${sessions.completed} OR ${sessions.playDuration} >= 0.9 * NULLIF(${items.runtimeTicks}, 0) / 10000000)`,
      totalWatchTimeSeconds: sum(sessions.playDuration),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...whereConditions))
    .groupBy(
      sessions.itemId,
      items.name,
      items.type,
      items.primaryImageTag,
      items.seriesName,
      items.productionYear,
      items.runtimeTicks,
    );

  const watches = watchedItems.map((item) => ({
    ...item,
    watchCount: countWatches({
      finishedPlays: Number(item.finishedPlays),
      watchTimeSeconds: Number(item.totalWatchTimeSeconds ?? 0),
      runtimeSeconds: Number(item.runtimeTicks ?? 0) / 10_000_000,
    }),
  }));
  const rewatchedItems = watches
    .filter((item) => item.watchCount > 1)
    .sort((a, b) => b.watchCount - a.watchCount);

  const topRewatchedItems = rewatchedItems.slice(0, 5).map((item) => ({
    itemId: item.itemId ?? "",
    itemName: item.itemName,
    itemType: item.itemType,
    playCount: item.watchCount,
    totalWatchTimeSeconds: Number(item.totalWatchTimeSeconds ?? 0),
    primaryImageTag: item.primaryImageTag,
    seriesName: item.seriesName,
    productionYear: item.productionYear,
  }));

  // Calculate rewatch stats
  const totalRewatches = rewatchedItems.reduce(
    (sum, item) => sum + (item.watchCount - 1),
    0,
  );

  const totalWatches = watches.reduce((sum, item) => sum + item.watchCount, 0);
  const rewatchPercentage =
    totalWatches > 0 ? Math.round((totalRewatches / totalWatches) * 100) : 0;

  const mostRewatched = rewatchedItems[0];

  return {
    mostRewatchedItem: mostRewatched
      ? {
          itemId: mostRewatched.itemId ?? "",
          itemName: mostRewatched.itemName,
          itemType: mostRewatched.itemType,
          rewatchCount: mostRewatched.watchCount - 1,
          primaryImageTag: mostRewatched.primaryImageTag,
          seriesName: mostRewatched.seriesName,
          productionYear: mostRewatched.productionYear,
        }
      : null,
    totalRewatches,
    rewatchPercentage,
    topRewatchedItems,
  };
}

export async function getWrappedGenrePercentiles(
  params: WrappedParams,
): Promise<GenrePercentile[]> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(
    `wrapped-percentiles-${params.serverId}-${params.userId}-${params.year}`,
  );

  const { serverId, userId, year, viewerUserId } = params;
  const timezone = await getServerTimezone(serverId);
  const { start, end } = getYearDateRange(year, timezone);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  // Get user's genre stats
  const userWhereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
  ];

  if (itemLibraryExclusion) userWhereConditions.push(itemLibraryExclusion);

  const userGenreStats = await db
    .select({
      genre: sql<string>`unnest(${genresOrSeriesGenres})`.as("genre"),
      watchTimeSeconds: sum(sessions.playDuration),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...userWhereConditions))
    .groupBy(sql`unnest(${genresOrSeriesGenres})`)
    .orderBy(desc(sum(sessions.playDuration)));

  if (userGenreStats.length === 0) {
    return [];
  }

  // Get all users' genre stats for comparison
  const serverWhereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    gte(sessions.startTime, start),
    lte(sessions.startTime, end),
    isNotNull(sessions.itemId),
    isNotNull(sessions.userId),
  ];

  if (userExclusion) serverWhereConditions.push(userExclusion);
  if (itemLibraryExclusion) serverWhereConditions.push(itemLibraryExclusion);

  // Get per-user genre totals for percentile calculation
  const allUsersGenreStats = await db
    .select({
      odUserId: sessions.userId,
      genre: sql<string>`unnest(${genresOrSeriesGenres})`.as("genre"),
      watchTimeSeconds: sum(sessions.playDuration),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(and(...serverWhereConditions))
    .groupBy(sessions.userId, sql`unnest(${genresOrSeriesGenres})`);

  // Calculate percentiles
  const userTopGenre = userGenreStats[0]?.genre;
  const percentiles: GenrePercentile[] = [];

  for (const userGenre of userGenreStats.slice(0, 5)) {
    const genre = userGenre.genre;
    const userTime = Number(userGenre.watchTimeSeconds ?? 0);

    // Get all users' watch time for this genre
    const genreWatchTimes = allUsersGenreStats
      .filter((s) => s.genre === genre)
      .map((s) => Number(s.watchTimeSeconds ?? 0))
      .sort((a, b) => a - b);

    // Calculate percentile
    const usersBelow = genreWatchTimes.filter((t) => t < userTime).length;
    const percentile =
      genreWatchTimes.length > 0
        ? Math.round((usersBelow / genreWatchTimes.length) * 100)
        : 0;

    // Calculate server average
    const serverAverage =
      genreWatchTimes.length > 0
        ? genreWatchTimes.reduce((a, b) => a + b, 0) / genreWatchTimes.length
        : 0;

    percentiles.push({
      genre,
      userWatchTimeSeconds: userTime,
      serverAverageSeconds: Math.round(serverAverage),
      percentile,
      isTopGenreForUser: genre === userTopGenre,
    });
  }

  return percentiles;
}

export async function getAvailableWrappedYears(
  serverId: number,
  userId: string,
): Promise<number[]> {
  "use cache";
  cacheTag("user-analytics");
  cacheLife("hours");
  cacheTag(`wrapped-years-${serverId}-${userId}`);

  const { userExclusion } = await getStatisticsExclusions(serverId);
  const startedAt = atTimezone(
    sessions.startTime,
    await getServerTimezone(serverId),
  );

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    isNotNull(sessions.startTime),
  ];

  if (userExclusion) whereConditions.push(userExclusion);

  const years = await db
    .selectDistinct({
      year: sql<number>`EXTRACT(YEAR FROM ${startedAt})`.as("year"),
    })
    .from(sessions)
    .where(and(...whereConditions))
    .orderBy(desc(sql`EXTRACT(YEAR FROM ${startedAt})`));

  return years.map((y) => Number(y.year)).filter((y) => !Number.isNaN(y));
}

export async function getWrappedData(
  params: WrappedParams,
): Promise<WrappedData> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(params.viewerUserId);
  getCacheLifeForYear(params.year);
  cacheTag(`wrapped-data-${params.serverId}-${params.userId}-${params.year}`);

  // Get user name
  const user = await db.query.users.findFirst({
    where: and(
      eq(users.id, params.userId),
      eq(users.serverId, params.serverId),
    ),
    columns: { name: true },
  });

  // Fetch all data in parallel
  const [
    overview,
    topItems,
    genres,
    peopleStats,
    activityPatterns,
    typeBreakdown,
    rewatchStats,
    genrePercentiles,
  ] = await Promise.all([
    getWrappedOverview(params),
    getWrappedTopItems(params),
    getWrappedGenreStats(params),
    getWrappedPeopleStats(params),
    getWrappedActivityPatterns(params),
    getWrappedTypeBreakdown(params),
    getWrappedRewatchStats(params),
    getWrappedGenrePercentiles(params),
  ]);

  return {
    year: params.year,
    userId: params.userId,
    userName: user?.name ?? "User",
    generatedAt: new Date().toISOString(),
    overview,
    topItems,
    genres,
    people: peopleStats,
    activityPatterns,
    typeBreakdown,
    rewatchStats,
    genrePercentiles,
  };
}
