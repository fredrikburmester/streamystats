import "server-only";

import {
  activities,
  db,
  itemPeople,
  items,
  libraries,
  people,
  sessions,
  users,
  watchlists,
} from "@streamystats/database";
import {
  type AnyColumn,
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { getStatisticsExclusions } from "./exclusions";

/**
 * Generic search result type that can represent any searchable entity
 */
export type SearchResult = {
  id: string;
  type: "item" | "user" | "watchlist" | "activity" | "session" | "actor";
  subtype?: string; // e.g., "Movie", "Series", "Episode" for items, "Actor", "Director" for actors
  title: string;
  subtitle?: string;
  imageId?: string;
  imageTag?: string;
  href: string;
  metadata?: Record<string, string>;
  rank?: number;
};

/**
 * Grouped search results by category
 */
export type SearchResults = {
  items: SearchResult[];
  users: SearchResult[];
  watchlists: SearchResult[];
  activities: SearchResult[];
  sessions: SearchResult[];
  actors: SearchResult[];
  total: number;
};

/**
 * What a search can be limited to
 */
const SEARCH_FILTER_TYPES = [
  "all", // All types (default)
  "media", // All media items (movies, series, episodes, etc.)
  "movies", // Movies only
  "series", // TV series only
  "episodes", // Episodes only
  "audio", // Audio/music only
  "people", // All people (actors, directors, writers)
  "actors", // Actors only
  "directors", // Directors only
  "writers", // Writers only
  "users", // Jellyfin users
  "watchlists", // Watchlists
  "activities", // Activities
  "sessions", // Sessions/history
] as const;

export type SearchFilterType = (typeof SEARCH_FILTER_TYPES)[number];

export function isSearchFilterType(
  value: string | null,
): value is SearchFilterType {
  return SEARCH_FILTER_TYPES.some((type) => type === value);
}

const ITEM_TYPES: Partial<Record<SearchFilterType, string[]>> = {
  movies: ["Movie"],
  series: ["Series"],
  episodes: ["Episode"],
  audio: ["Audio", "MusicAlbum", "MusicArtist", "MusicVideo"],
};

const PERSON_TYPES: Partial<Record<SearchFilterType, string>> = {
  actors: "Actor",
  directors: "Director",
  writers: "Writer",
};

// Longer than any title, and it bounds the cost of comparing trigrams.
const MAX_QUERY_LENGTH = 200;

// A wrong letter in the middle of a five-letter word leaves a similarity of
// 0.5, which pg_trgm's default of 0.6 would miss.
const FUZZY_THRESHOLD = 0.5;

/** Match the text itself: %, _ and \ mean something in a LIKE pattern. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function anyColumn(
  columns: AnyColumn[],
  condition: (column: AnyColumn) => SQL,
): SQL {
  return sql`(${sql.join(columns.map(condition), sql` OR `)})`;
}

function containsText(columns: AnyColumn[], query: string): SQL {
  return anyColumn(columns, (column) =>
    ilike(column, `%${escapeLike(query)}%`),
  );
}

/**
 * The conditions for finding the text in a title, to be tried in order until
 * there are enough results. A trigram index can't look up one or two letters
 * in the middle of a word, only at the start of one, so that goes first.
 */
function literalConditions(columns: AnyColumn[], query: string): SQL[] {
  const contains = containsText(columns, query);
  if ([...query].length > 2) return [contains];

  const text = escapeLike(query);
  const startsWord = anyColumn(
    columns,
    (column) =>
      sql`${ilike(column, `${text}%`)} OR ${ilike(column, `% ${text}%`)}`,
  );
  return [startsWord, contains];
}

/** Exact title, then prefix, start of a word, and anywhere in it. */
function literalRank(columns: AnyColumn[], query: string): SQL<number> {
  const text = escapeLike(query);
  const wordStart = `\\m${escapeRegex(query)}`;
  return sql<number>`CASE
    WHEN ${anyColumn(columns, (column) => ilike(column, text))} THEN 1
    WHEN ${anyColumn(columns, (column) => ilike(column, `${text}%`))} THEN 0.9
    WHEN ${anyColumn(columns, (column) => sql`${column} ~* ${wordStart}`)} THEN 0.8
    ELSE 0.7
  END::float8`;
}

/**
 * Titles that look like the query. word_similarity() > n would say the same,
 * but only the operator can use a trigram index.
 */
function looksLike(columns: AnyColumn[], query: string): SQL {
  return anyColumn(columns, (column) => sql`${query} <% ${column}`);
}

/** Below any literal match. The whole title decides between equal parts. */
function similarityRank(column: AnyColumn, query: string): SQL<number> {
  return sql<number>`(0.5 * word_similarity(${query}, ${column}) + 0.1 * similarity(${query}, ${column}))::float8`;
}

type Executor = Pick<typeof db, "select">;

/**
 * Run a query that uses looksLike(). The operator's threshold is a setting, so
 * it's set for this transaction only: the connection goes back to the pool.
 */
async function withFuzzyThreshold<T>(
  run: (executor: Executor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${String(FUZZY_THRESHOLD)}, true)`,
    );
    return run(tx);
  });
}

/**
 * Search items (movies, series, episodes, etc.) by title and original title.
 * Only when that finds too few, also by similar titles, words in any order,
 * the name of the series and the overview, all ranked below it.
 */
async function searchItems({
  serverId,
  query,
  limit,
  viewerUserId,
  types,
}: {
  serverId: number;
  query: string;
  limit: number;
  viewerUserId?: string;
  types?: string[];
}): Promise<SearchResult[]> {
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );
  const titles = [items.name, items.originalTitle];

  const find = ({
    executor,
    condition,
    rank,
    foundIds,
  }: {
    executor: Executor;
    condition: SQL;
    rank: SQL<number>;
    foundIds: string[];
  }) =>
    executor
      .select({
        id: items.id,
        name: items.name,
        type: items.type,
        series_name: items.seriesName,
        season_name: items.seasonName,
        index_number: items.indexNumber,
        parent_index_number: items.parentIndexNumber,
        production_year: items.productionYear,
        primary_image_tag: items.primaryImageTag,
        series_primary_image_tag: items.seriesPrimaryImageTag,
        series_id: items.seriesId,
        library_name: libraries.name,
        rank: rank.as("rank"),
      })
      .from(items)
      .leftJoin(
        libraries,
        and(
          eq(items.libraryId, libraries.id),
          eq(items.serverId, libraries.serverId),
        ),
      )
      .where(
        and(
          eq(items.serverId, serverId),
          isNull(items.deletedAt),
          itemLibraryExclusion,
          types ? inArray(items.type, types) : undefined,
          foundIds.length > 0 ? notInArray(items.id, foundIds) : undefined,
          condition,
        ),
      )
      .orderBy(
        desc(sql`rank`),
        desc(sql`${items.type} IN ('Movie', 'Series')`),
        sql`${items.communityRating} DESC NULLS LAST`,
        items.name,
        items.id,
      )
      .limit(limit - foundIds.length);

  const results: Awaited<ReturnType<typeof find>> = [];
  for (const condition of literalConditions(titles, query)) {
    if (results.length >= limit) break;
    results.push(
      ...(await find({
        executor: db,
        condition,
        rank: literalRank(titles, query),
        foundIds: results.map((item) => item.id),
      })),
    );
  }

  const letters = [...query].length;
  if (results.length < limit && letters > 2) {
    const inSeriesName = containsText([items.seriesName], query);
    // Three letters look like too much else
    const similar =
      letters > 3
        ? looksLike([...titles, items.seriesName], query)
        : sql`false`;
    const words = sql`plainto_tsquery('english', ${query})`;
    // Weight A holds the titles, B the overview and genres
    const isTitleMatch = sql`(${inSeriesName} OR ${similar} OR ts_filter(${items.searchVector}, '{a}') @@ ${words})`;
    const rank = sql<number>`CASE WHEN ${isTitleMatch}
      THEN GREATEST(
        ${similarityRank(items.name, query)},
        ${similarityRank(items.originalTitle, query)},
        0.4 * word_similarity(${query}, ${items.seriesName}),
        0.1
      )
      ELSE 0.05
    END::float8`;
    results.push(
      ...(await withFuzzyThreshold((executor) =>
        find({
          executor,
          condition: sql`(${inSeriesName} OR ${similar} OR ${items.searchVector} @@ ${words})`,
          rank,
          foundIds: results.map((item) => item.id),
        }),
      )),
    );
  }

  return results.map((item) => {
    let subtitle = "";
    if (item.type === "Episode" && item.series_name) {
      subtitle = item.series_name;
      if (item.parent_index_number !== null && item.index_number !== null) {
        subtitle += ` - S${item.parent_index_number}E${item.index_number}`;
      }
    } else if (item.type === "Season" && item.series_name) {
      subtitle = item.series_name;
    } else if (item.production_year) {
      subtitle = String(item.production_year);
    }

    // Use series image for episodes if available
    const imageId =
      item.type === "Episode" && item.series_id ? item.series_id : item.id;
    const imageTag =
      item.type === "Episode" && item.series_primary_image_tag
        ? item.series_primary_image_tag
        : item.primary_image_tag;

    return {
      id: item.id,
      type: "item" as const,
      subtype: item.type,
      title: item.name,
      subtitle,
      imageId,
      imageTag: imageTag ?? undefined,
      href: `/library/${item.id}`,
      metadata: {
        ...(item.library_name ? { libraryName: item.library_name } : {}),
      },
      rank: item.rank,
    };
  });
}

/**
 * Search users
 */
async function searchUsers(
  serverId: number,
  query: string,
  limit: number = 5,
  viewerUserId?: string,
): Promise<SearchResult[]> {
  const pattern = `%${escapeLike(query)}%`;
  const results = await db
    .select({
      id: users.id,
      name: users.name,
      isAdministrator: users.isAdministrator,
      rank: sql<number>`CASE
        WHEN search_vector IS NOT NULL
        THEN ts_rank_cd(search_vector, plainto_tsquery('english', ${query}))
        ELSE 0
      END`.as("rank"),
    })
    .from(users)
    .where(
      and(
        eq(users.serverId, serverId),
        viewerUserId ? eq(users.id, viewerUserId) : undefined,
        or(
          sql`search_vector @@ plainto_tsquery('english', ${query})`,
          ilike(users.name, pattern),
        ),
      ),
    )
    .orderBy(desc(sql`rank`))
    .limit(limit);

  return results.map((user) => ({
    id: user.id,
    type: "user" as const,
    title: user.name,
    subtitle: user.isAdministrator ? "Administrator" : "User",
    href: `/users/${user.id}`,
    rank: user.rank,
  }));
}

/**
 * Search watchlists
 */
async function searchWatchlists(
  serverId: number,
  query: string,
  userId: string,
  limit: number = 5,
): Promise<SearchResult[]> {
  const pattern = `%${escapeLike(query)}%`;
  const results = await db
    .select({
      id: watchlists.id,
      name: watchlists.name,
      description: watchlists.description,
      isPublic: watchlists.isPublic,
      ownerId: watchlists.userId,
      rank: sql<number>`CASE
        WHEN search_vector IS NOT NULL
        THEN ts_rank_cd(search_vector, plainto_tsquery('english', ${query}))
        ELSE 0
      END`.as("rank"),
    })
    .from(watchlists)
    .where(
      and(
        eq(watchlists.serverId, serverId),
        or(eq(watchlists.userId, userId), eq(watchlists.isPublic, true)),
        or(
          sql`search_vector @@ plainto_tsquery('english', ${query})`,
          ilike(watchlists.name, pattern),
        ),
      ),
    )
    .orderBy(desc(sql`rank`))
    .limit(limit);

  return results.map((wl) => ({
    id: String(wl.id),
    type: "watchlist" as const,
    title: wl.name,
    subtitle: wl.description ?? (wl.isPublic ? "Public" : "Private"),
    href: `/watchlists/${wl.id}`,
    metadata: wl.ownerId === userId ? { owner: "You" } : undefined,
    rank: wl.rank,
  }));
}

/**
 * Search activities
 */
async function searchActivities(
  serverId: number,
  query: string,
  limit: number = 5,
): Promise<SearchResult[]> {
  const pattern = `%${escapeLike(query)}%`;
  const results = await db
    .select({
      id: activities.id,
      name: activities.name,
      shortOverview: activities.shortOverview,
      type: activities.type,
      date: activities.date,
      severity: activities.severity,
      rank: sql<number>`CASE
        WHEN search_vector IS NOT NULL
        THEN ts_rank_cd(search_vector, plainto_tsquery('english', ${query}))
        ELSE 0
      END`.as("rank"),
    })
    .from(activities)
    .where(
      and(
        eq(activities.serverId, serverId),
        or(
          sql`search_vector @@ plainto_tsquery('english', ${query})`,
          ilike(activities.name, pattern),
        ),
      ),
    )
    .orderBy(desc(sql`rank`), desc(activities.date))
    .limit(limit);

  return results.map((activity) => ({
    id: activity.id,
    type: "activity" as const,
    subtype: activity.type,
    title: activity.name,
    subtitle: activity.shortOverview ?? activity.type,
    href: `/activities?search=${encodeURIComponent(activity.name)}`,
    metadata: {
      severity: activity.severity,
      date: activity.date.toISOString(),
    },
    rank: activity.rank,
  }));
}

/** The History page is for admins, so anyone else goes to the title. */
function sessionHref(
  session: { itemId: string | null; itemName: string | null },
  viewerUserId?: string,
): string {
  if (!viewerUserId) {
    return `/history?search=${encodeURIComponent(session.itemName ?? "")}`;
  }
  return session.itemId
    ? `/library/${session.itemId}`
    : `/users/${viewerUserId}`;
}

/**
 * Search sessions/history (uses ILIKE since sessions don't have search_vector)
 */
async function searchSessions(
  serverId: number,
  query: string,
  limit: number = 5,
  viewerUserId?: string,
): Promise<SearchResult[]> {
  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const pattern = `%${escapeLike(query)}%`;
  const results = await db
    .select({
      id: sessions.id,
      itemName: sessions.itemName,
      seriesName: sessions.seriesName,
      userName: sessions.userName,
      deviceName: sessions.deviceName,
      clientName: sessions.clientName,
      startTime: sessions.startTime,
      itemId: sessions.itemId,
    })
    .from(sessions)
    .leftJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(
      and(
        eq(sessions.serverId, serverId),
        viewerUserId ? eq(sessions.userId, viewerUserId) : undefined,
        userExclusion,
        itemLibraryExclusion,
        or(
          ilike(sessions.itemName, pattern),
          ilike(sessions.seriesName, pattern),
          ilike(sessions.userName, pattern),
          ilike(sessions.deviceName, pattern),
          ilike(sessions.clientName, pattern),
        ),
      ),
    )
    .orderBy(desc(sessions.startTime))
    .limit(limit);

  return results.map((session) => ({
    id: session.id,
    type: "session" as const,
    title: session.itemName ?? "Unknown",
    subtitle: `${session.userName} - ${session.clientName ?? session.deviceName ?? "Unknown device"}`,
    href: sessionHref(session, viewerUserId),
    metadata: {
      date: session.startTime?.toISOString() ?? "",
    },
  }));
}

/**
 * Search people (actors, directors, etc.), and only when too few names hold
 * the text, by similar names. That also finds "cranston bryan".
 * The type is stored per item, so a person has the one they have most often.
 */
async function searchActors({
  serverId,
  query,
  limit,
  viewerUserId,
  personType,
}: {
  serverId: number;
  query: string;
  limit: number;
  viewerUserId?: string;
  personType?: string;
}): Promise<SearchResult[]> {
  const names = [people.name];

  // Someone who is only in titles the viewer can't see has no page to open
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );
  const inVisibleTitle = itemLibraryExclusion
    ? sql`EXISTS (
        SELECT 1
        FROM item_people visible
        JOIN ${items} ON ${items.serverId} = visible.server_id AND ${items.id} = visible.item_id
        WHERE visible.person_id = ${people.id}
          AND visible.server_id = ${people.serverId}
          AND ${items.deletedAt} IS NULL
          AND ${itemLibraryExclusion}
      )`
    : undefined;

  const find = ({
    executor,
    condition,
    rank,
    foundIds,
  }: {
    executor: Executor;
    condition: SQL;
    rank: SQL<number>;
    foundIds: string[];
  }) => {
    // Sorted before the types are looked up, so with a type filter that stops
    // at the limit instead of going through everyone who matches. OFFSET 0
    // keeps the planner from merging the two.
    const matches = executor
      .select({
        id: people.id,
        serverId: people.serverId,
        name: people.name,
        primaryImageTag: people.primaryImageTag,
        rank: rank.as("rank"),
      })
      .from(people)
      .where(
        and(
          eq(people.serverId, serverId),
          foundIds.length > 0 ? notInArray(people.id, foundIds) : undefined,
          condition,
          inVisibleTitle,
        ),
      )
      .orderBy(desc(sql`rank`), people.name, people.id)
      .offset(0)
      .as("matches");
    const primaryType = executor
      .select({ type: itemPeople.type })
      .from(itemPeople)
      .where(
        and(
          eq(itemPeople.personId, matches.id),
          eq(itemPeople.serverId, matches.serverId),
        ),
      )
      .groupBy(itemPeople.type)
      .orderBy(desc(count()), itemPeople.type)
      .limit(1)
      .as("primary_type");
    return executor
      .select({
        id: matches.id,
        name: matches.name,
        primaryType: primaryType.type,
        primaryImageTag: matches.primaryImageTag,
        rank: matches.rank,
      })
      .from(matches)
      .leftJoinLateral(primaryType, sql`true`)
      .where(personType ? eq(primaryType.type, personType) : undefined)
      .orderBy(desc(matches.rank), matches.name, matches.id)
      .limit(limit - foundIds.length);
  };

  const results: Awaited<ReturnType<typeof find>> = [];
  for (const condition of literalConditions(names, query)) {
    if (results.length >= limit) break;
    results.push(
      ...(await find({
        executor: db,
        condition,
        rank: literalRank(names, query),
        foundIds: results.map((person) => person.id),
      })),
    );
  }

  if (results.length < limit && [...query].length > 3) {
    results.push(
      ...(await withFuzzyThreshold((executor) =>
        find({
          executor,
          condition: looksLike(names, query),
          rank: similarityRank(people.name, query),
          foundIds: results.map((person) => person.id),
        }),
      )),
    );
  }

  return results.map((person) => ({
    id: person.id,
    type: "actor" as const,
    subtype: person.primaryType ?? "Unknown",
    title: person.name,
    subtitle: person.primaryType ?? "Unknown",
    imageId: person.id,
    imageTag: person.primaryImageTag ?? undefined,
    href: `/actors/${encodeURIComponent(person.id)}`,
    rank: person.rank,
  }));
}

/**
 * Global search across all entity types. With a viewerUserId, for anyone who
 * is not an admin, it only finds that user's own account and history.
 */
export async function globalSearch(
  serverId: number,
  rawQuery: string,
  userId: string,
  options: {
    itemLimit?: number;
    userLimit?: number;
    watchlistLimit?: number;
    activityLimit?: number;
    sessionLimit?: number;
    actorLimit?: number;
    type?: SearchFilterType;
  } = {},
  viewerUserId?: string,
): Promise<SearchResults> {
  const {
    itemLimit = 10,
    userLimit = 5,
    watchlistLimit = 5,
    activityLimit = 5,
    sessionLimit = 5,
    actorLimit = 5,
    type = "all",
  } = options;

  // Postgres has no text with a NUL in it
  const query = [...rawQuery.replaceAll("\0", "").trim().replace(/\s+/g, " ")]
    .slice(0, MAX_QUERY_LENGTH)
    .join("")
    .trim();

  if (!query) {
    return {
      items: [],
      users: [],
      watchlists: [],
      activities: [],
      sessions: [],
      actors: [],
      total: 0,
    };
  }

  const wants = (...types: SearchFilterType[]) =>
    type === "all" || types.includes(type);

  // Execute all searches in parallel
  const [
    itemResults,
    userResults,
    watchlistResults,
    activityResults,
    sessionResults,
    actorResults,
  ] = await Promise.all([
    wants("media", "movies", "series", "episodes", "audio")
      ? searchItems({
          serverId,
          query,
          limit: itemLimit,
          viewerUserId,
          types: ITEM_TYPES[type],
        })
      : [],
    wants("users") ? searchUsers(serverId, query, userLimit, viewerUserId) : [],
    wants("watchlists")
      ? searchWatchlists(serverId, query, userId, watchlistLimit)
      : [],
    // The activity log holds everyone's sign-ins and IP addresses.
    wants("activities") && !viewerUserId
      ? searchActivities(serverId, query, activityLimit)
      : [],
    wants("sessions")
      ? searchSessions(serverId, query, sessionLimit, viewerUserId)
      : [],
    wants("people", "actors", "directors", "writers")
      ? searchActors({
          serverId,
          query,
          limit: actorLimit,
          viewerUserId,
          personType: PERSON_TYPES[type],
        })
      : [],
  ]);

  const total =
    itemResults.length +
    userResults.length +
    watchlistResults.length +
    activityResults.length +
    sessionResults.length +
    actorResults.length;

  return {
    items: itemResults,
    users: userResults,
    watchlists: watchlistResults,
    activities: activityResults,
    sessions: sessionResults,
    actors: actorResults,
    total,
  };
}
