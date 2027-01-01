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
  ne,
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

// Jellyfin calls an actor in single episodes a guest star
const PERSON_TYPES: Partial<Record<SearchFilterType, string[]>> = {
  actors: ["Actor", "GuestStar"],
  directors: ["Director"],
  writers: ["Writer"],
};

// Everyone on a song is a person too, next to the cast and crew
const MUSIC_TYPES = ["Audio", "MusicAlbum", "MusicArtist", "MusicVideo"];

// Longer than any title, and it bounds the cost of comparing trigrams.
const MAX_QUERY_LENGTH = 200;

// A wrong letter in the middle of a five-letter word leaves a similarity of
// 0.5, which pg_trgm's default of 0.6 would miss.
const FUZZY_THRESHOLD = 0.5;

// Once a title holds the text itself, it was probably no typo: "the office"
// shouldn't bring "House of the Dragon", but "dark night" may mean a knight.
const STRICT_FUZZY_THRESHOLD = 0.7;

/** Match the text itself: %, _ and \ mean something in a LIKE pattern. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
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
 * What search_words() makes of the query: lower case, without accents, and
 * with a space or nothing for punctuation. So "spider man" and "spiderman"
 * both find "Spider-Man", whose key holds the two. Empty for only symbols.
 */
async function getSearchWords(query: string): Promise<string[]> {
  const [row] = await db.execute<{ spaced: string; joined: string }>(
    sql`SELECT search_words(${query}, ' ') AS spaced, search_words(${query}, '') AS joined`,
  );
  return [...new Set([row?.spaced ?? "", row?.joined ?? ""])].filter(Boolean);
}

/** Every form of the names, each on a line of its own. These are indexed. */
const ITEM_KEY = sql`search_key(${items.name}, ${items.originalTitle})`;
const PERSON_KEY = sql`search_key(${people.name}, NULL)`;

/** Whether the key has any of the words in one of the places around them. */
function keyHas(key: SQL, words: string[], places: [string, string][]): SQL {
  const patterns = words.flatMap((text) =>
    places.map(([before, after]) => sql`${key} LIKE ${before + text + after}`),
  );
  return sql`(${sql.join(patterns, sql` OR `)})`;
}

const EXACT: [string, string][] = [["%\n", "\n%"]];
const FIRST_WORDS: [string, string][] = [["%\n", " %"]];
const FIRST_LETTERS: [string, string][] = [["%\n", "%"]];
const WHOLE_WORDS: [string, string][] = [
  ["% ", " %"],
  ["% ", "\n%"],
];
const WORD_START: [string, string][] = [
  ["%\n", "%"],
  ["% ", "%"],
];
const ANYWHERE: [string, string][] = [["%", "%"]];

/**
 * The conditions for finding the text in a name, to be tried in order until
 * there are enough results. A trigram index can't look up one or two letters
 * in the middle of a word, only at the start of one, so that goes first, and
 * the rest reads the names themselves, which is faster than making their keys.
 */
function literalConditions({
  key,
  columns,
  words,
  query,
}: {
  key: SQL;
  columns: AnyColumn[];
  words: string[];
  query: string;
}): SQL[] {
  const [spaced] = words;
  if (!spaced) return [containsText(columns, query)];
  if ([...spaced].length > 2) return [keyHas(key, words, ANYWHERE)];
  return [keyHas(key, words, WORD_START), containsText(columns, query)];
}

/**
 * How well the text fits the name, from the whole name to somewhere in it.
 * OFFSET 0 keeps the planner from making the key again for every comparison.
 */
function literalRank(
  key: SQL,
  words: string[],
  ranks: [[string, string][], number][],
): SQL<number> {
  if (words.length === 0) return sql<number>`0.7::float8`;
  const made = sql`made.key`;
  const cases = ranks.map(
    ([places, rank]) =>
      sql`WHEN ${keyHas(made, words, places)} THEN ${sql.raw(String(rank))}`,
  );
  return sql<number>`(SELECT CASE ${sql.join(cases, sql` `)} ELSE 0.7 END::float8 FROM (SELECT ${key} AS key OFFSET 0) made)`;
}

const TITLE_RANKS: [[string, string][], number][] = [
  [EXACT, 1],
  [FIRST_WORDS, 0.95],
  [FIRST_LETTERS, 0.9],
  [WHOLE_WORDS, 0.85],
  [WORD_START, 0.8],
];

// A last name says as much as a first name
const NAME_RANKS: [[string, string][], number][] = [
  [EXACT, 1],
  [[...FIRST_WORDS, ...WHOLE_WORDS], 0.9],
  [WORD_START, 0.8],
];

/**
 * Text that looks like the query. word_similarity() > n would say the same,
 * but only the operator can use a trigram index.
 */
function looksLike(text: SQL | AnyColumn, query: string): SQL {
  return sql`${query} <% ${text}`;
}

/** Below any literal match. The whole name decides between equal parts. */
function similarityRank({
  key,
  names,
  query,
}: {
  key: SQL;
  names: AnyColumn[];
  query: string;
}): SQL<number> {
  const whole = names.map((name) => sql`similarity(${query}, ${name})`);
  return sql<number>`(0.5 * word_similarity(${query}, ${key}) + 0.1 * GREATEST(${sql.join(whole, sql`, `)}))::float8`;
}

type Executor = Pick<typeof db, "select">;

/**
 * Run a query that uses looksLike(). The operator's threshold is a setting, so
 * it's set for this transaction only: the connection goes back to the pool.
 */
async function withFuzzyThreshold<T>(
  threshold: number,
  run: (executor: Executor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${String(threshold)}, true)`,
    );
    return run(tx);
  });
}

/**
 * Search items (movies, series, episodes, etc.) by title and original title.
 * Folders are left out: they only repeat the titles in them.
 * Only when that finds too few, also by similar titles, words in any order,
 * the name of the series and the overview, all ranked below it.
 */
async function searchItems({
  serverId,
  query,
  words,
  limit,
  viewerUserId,
  types,
}: {
  serverId: number;
  query: string;
  words: string[];
  limit: number;
  viewerUserId?: string;
  types?: string[];
}): Promise<SearchResult[]> {
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

  const titles = [items.name, items.originalTitle];
  // Someone who types an accent means it
  const hasAccent = /[^\0-\x7f]/.test(query);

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
          types ? inArray(items.type, types) : ne(items.type, "Folder"),
          foundIds.length > 0 ? notInArray(items.id, foundIds) : undefined,
          condition,
        ),
      )
      .orderBy(
        desc(sql`rank`),
        ...(hasAccent
          ? [sql`${containsText(titles, query)} DESC NULLS LAST`]
          : []),
        desc(sql`${items.type} IN ('Movie', 'Series')`),
        sql`${items.communityRating} DESC NULLS LAST`,
        items.name,
        items.id,
      )
      .limit(limit - foundIds.length);

  const results: Awaited<ReturnType<typeof find>> = [];
  for (const condition of literalConditions({
    key: ITEM_KEY,
    columns: titles,
    words,
    query,
  })) {
    if (results.length >= limit) break;
    results.push(
      ...(await find({
        executor: db,
        condition,
        rank: literalRank(ITEM_KEY, words, TITLE_RANKS),
        foundIds: results.map((item) => item.id),
      })),
    );
  }

  const [spaced = ""] = words;
  const letters = [...spaced].length;
  if (results.length < limit && letters > 2) {
    // Their names through the series, whose key has an index already
    const series = await db
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          eq(items.serverId, serverId),
          isNull(items.deletedAt),
          eq(items.type, "Series"),
          keyHas(ITEM_KEY, words, ANYWHERE),
        ),
      );
    const inSeriesName = sql`(${containsText([items.seriesName], query)} OR ${inArray(
      items.seriesId,
      series.map(({ id }) => id),
    )})`;
    // Three letters look like too much else
    const similar =
      letters > 3
        ? sql`(${looksLike(ITEM_KEY, spaced)} OR ${looksLike(items.seriesName, query)})`
        : sql`false`;
    const allWords = sql`plainto_tsquery('english', ${query})`;
    // Weight A holds the titles, B the overview and genres
    const isTitleMatch = sql`(${inSeriesName} OR ${similar} OR ts_filter(${items.searchVector}, '{a}') @@ ${allWords})`;
    const rank = sql<number>`CASE WHEN ${isTitleMatch}
      THEN GREATEST(
        ${similarityRank({ key: ITEM_KEY, names: titles, query: spaced })},
        0.4 * word_similarity(${query}, ${items.seriesName}),
        0.1
      )
      ELSE 0.05
    END::float8`;
    results.push(
      ...(await withFuzzyThreshold(
        results.length > 0 ? STRICT_FUZZY_THRESHOLD : FUZZY_THRESHOLD,
        (executor) =>
          find({
            executor,
            condition: sql`(${inSeriesName} OR ${similar} OR ${items.searchVector} @@ ${allWords})`,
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
 * Search people (actors, directors, etc.), and only when no name holds the
 * text, by similar names. That also finds "cranston bryan". Among names
 * that fit as well, whoever is in most titles here comes first.
 * With types, a person needs one such credit, so an actor who mostly directs
 * is found as both. Musicians only count without types.
 */
async function searchActors({
  serverId,
  query,
  words,
  limit,
  viewerUserId,
  castAndCrewOnly,
  types,
}: {
  serverId: number;
  query: string;
  words: string[];
  limit: number;
  viewerUserId?: string;
  castAndCrewOnly: boolean;
  types?: string[];
}): Promise<SearchResult[]> {
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId,
  );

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
    // OFFSET 0 has the rank made once per person, before their credits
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
        ),
      )
      .offset(0)
      .as("matches");
    // Someone without a title the viewer can open has nothing on their page,
    // and the join leaves them out.
    return executor
      .select({
        id: matches.id,
        name: matches.name,
        primaryType: sql<string>`mode() WITHIN GROUP (ORDER BY ${itemPeople.type})`,
        primaryImageTag: matches.primaryImageTag,
        rank: matches.rank,
      })
      .from(matches)
      .innerJoin(
        itemPeople,
        and(
          eq(itemPeople.personId, matches.id),
          eq(itemPeople.serverId, matches.serverId),
          types ? inArray(itemPeople.type, types) : undefined,
        ),
      )
      .innerJoin(
        items,
        and(
          eq(items.serverId, itemPeople.serverId),
          eq(items.id, itemPeople.itemId),
          isNull(items.deletedAt),
          itemLibraryExclusion,
          castAndCrewOnly ? notInArray(items.type, MUSIC_TYPES) : undefined,
        ),
      )
      .groupBy(matches.id, matches.name, matches.primaryImageTag, matches.rank)
      .orderBy(
        desc(matches.rank),
        desc(
          sql`count(DISTINCT coalesce(${items.seriesId}, ${items.id})) FILTER (WHERE ${notInArray(items.type, MUSIC_TYPES)})`,
        ),
        // Musicians, who have no other titles
        desc(count()),
        matches.name,
        matches.id,
      )
      .limit(limit - foundIds.length);
  };

  const results: Awaited<ReturnType<typeof find>> = [];
  for (const condition of literalConditions({
    key: PERSON_KEY,
    columns: [people.name],
    words,
    query,
  })) {
    if (results.length >= limit) break;
    results.push(
      ...(await find({
        executor: db,
        condition,
        rank: literalRank(PERSON_KEY, words, NAME_RANKS),
        foundIds: results.map((person) => person.id),
      })),
    );
  }

  const [spaced = ""] = words;
  if (results.length === 0 && [...spaced].length > 3) {
    results.push(
      ...(await withFuzzyThreshold(FUZZY_THRESHOLD, (executor) =>
        find({
          executor,
          condition: looksLike(PERSON_KEY, spaced),
          rank: similarityRank({
            key: PERSON_KEY,
            names: [people.name],
            query: spaced,
          }),
          foundIds: [],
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

  const words = await getSearchWords(query);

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
          words,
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
          words,
          limit: actorLimit,
          viewerUserId,
          castAndCrewOnly: type !== "all",
          types: PERSON_TYPES[type],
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
