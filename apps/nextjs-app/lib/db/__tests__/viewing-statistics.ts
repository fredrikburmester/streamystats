import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  activities,
  closeConnection,
  db,
  itemLibraries,
  itemPeople,
  items,
  libraries,
  type NewSession,
  people,
  servers,
  sessions,
  users,
} from "@streamystats/database";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";

mock.module("server-only", () => ({}));
mock.module("next/cache", () => ({
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
}));
const { getActorDetails } = await import("../actors");
const { getHistory, getUserHistory } = await import("../history");
const { getItemWatchCountByMonth } = await import("../items");
const { getLibraryItemsWithStats } = await import("../library-statistics");
const { getUserHourHistogram } = await import("../locations");
const {
  getTopDirectorActorCombinations,
  getTopPeopleByPlayCount,
  getTopPeopleByWatchTime,
} = await import("../people-stats");
const { getSimilarSeries } = await import("../similar-series-statistics");
const {
  getMostActiveUsersDay,
  getMostWatchedDay,
  getMostWatchedItems,
  getWatchTimeByLibrary,
  getWatchTimePerType,
} = await import("../statistics");
const { getTranscodingStatisticsOverTime } = await import(
  "../transcoding-statistics"
);
const {
  getTotalWatchTime,
  getUserActivityPerDay,
  getUserGenreStats,
  getUserWatchStats,
  getWatchTimePerHour,
  getWatchTimePerWeekDay,
} = await import("../users");
const {
  getAvailableWrappedYears,
  getWrappedActivityPatterns,
  getWrappedGenreStats,
  getWrappedOverview,
  getWrappedPeopleStats,
  getWrappedRewatchStats,
} = await import("../wrapped");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;
const HOUR = 3600;

describe.skipIf(!testUrl)("viewing statistics", () => {
  const suffix = crypto.randomUUID();
  const id = (name: string) => `${name}-${suffix}`;
  let serverId = 0;

  const play = (
    user: string,
    item: string,
    startTime: string,
    values: Partial<NewSession> = {},
  ): NewSession => ({
    id: crypto.randomUUID(),
    serverId,
    userId: id(user),
    userName: user,
    userServerId: id(user),
    itemId: id(item),
    startTime: new Date(startTime),
    playDuration: HOUR,
    completed: false,
    isPaused: false,
    isMuted: false,
    isActive: false,
    isTranscoded: false,
    rawData: {},
    ...values,
  });

  beforeAll(async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith("_test"))
      throw new Error("Use a dedicated database ending in _test");
    await closeConnection();
    process.env.DATABASE_URL = testUrl;
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/drizzle", import.meta.url),
      ),
    });
    const [server] = await db
      .insert(servers)
      .values({
        name: "Viewing",
        url: `http://viewing.invalid/${suffix}`,
        apiKey: "fixture",
        timezone: "Europe/Stockholm",
      })
      .returning();
    if (!server) throw new Error("Missing server");
    serverId = server.id;
    await db.insert(libraries).values([
      { serverId, id: id("movies"), name: "Movies", type: "movies" },
      { serverId, id: id("kids"), name: "Kids", type: "movies" },
      { serverId, id: id("shows"), name: "Shows", type: "tvshows" },
    ]);
    await db.insert(users).values(
      ["night", "fan", "repeat", "other"].map((name) => ({
        id: id(name),
        serverId,
        name,
      })),
    );
    const item = {
      serverId,
      rawData: {},
      isFolder: false,
      libraryId: id("movies"),
      runtimeTicks: 2 * HOUR * 10_000_000,
    };
    const episode = {
      ...item,
      libraryId: id("shows"),
      type: "Episode",
      seriesId: id("show"),
    };
    await db.insert(items).values([
      { ...item, id: id("film"), name: "Film", type: "Movie" },
      { ...item, id: id("twice"), name: "Twice", type: "Movie" },
      { ...item, id: id("credits"), name: "Credits", type: "Movie" },
      { ...item, id: id("sampled"), name: "Sampled", type: "Movie" },
      { ...item, id: id("imported"), name: "Imported", type: "Movie" },
      {
        ...item,
        libraryId: id("shows"),
        id: id("show"),
        name: "Show",
        type: "Series",
        genres: ["Anime"],
        embedding: [1, 0, 0],
      },
      {
        ...item,
        libraryId: id("shows"),
        id: id("alike"),
        name: "Alike",
        type: "Series",
        embedding: [1, 0.1, 0],
      },
      { ...episode, id: id("e1"), name: "One", genres: [] },
      { ...episode, id: id("e2"), name: "Two", genres: ["Comedy"] },
      { ...episode, id: id("e3"), name: "Three", genres: null },
      {
        ...episode,
        id: id("e0"),
        name: "Removed",
        deletedAt: new Date("2026-02-01T00:00:00Z"),
      },
    ]);
    await db.insert(itemLibraries).values([
      { serverId, itemId: id("film"), libraryId: id("movies") },
      { serverId, itemId: id("film"), libraryId: id("kids") },
    ]);
    await db.insert(people).values(
      ["star", "guest", "maker", "helper"].map((name) => ({
        id: id(name),
        serverId,
        name,
      })),
    );
    const credit = (
      item: string,
      person: string,
      type: string,
      sortOrder = 0,
    ) => ({
      serverId,
      itemId: id(item),
      personId: id(person),
      type,
      sortOrder,
    });
    await db.insert(itemPeople).values([
      credit("show", "star", "Actor"),
      credit("show", "guest", "Actor", 1),
      credit("show", "maker", "Director", 2),
      credit("e1", "star", "Actor"),
      credit("e1", "maker", "Director", 1),
      credit("e2", "star", "Actor"),
      credit("e2", "guest", "Actor", 1),
      credit("e2", "helper", "Director", 2),
      credit("e2", "helper", "Writer", 3),
      credit("e0", "helper", "Actor"),
      // Nobody is known for e3
    ]);
    await db.insert(sessions).values([
      // 00:30 on 10 January and 11 January in Stockholm, an hour ahead of UTC
      play("night", "film", "2026-01-09T23:30:00Z"),
      play("night", "film", "2026-01-10T23:30:00Z"),
      // 00:30 on 5 July, two hours ahead
      play("night", "film", "2026-07-04T22:30:00Z"),
      // New Year's night: 2026 there, 2025 in UTC
      play("night", "film", "2025-12-31T23:30:00Z"),
      // Recorded when the show had another ID
      play("fan", "e1", "2026-03-01T12:00:00Z", { seriesId: id("old-show") }),
      play("fan", "e2", "2026-03-02T12:00:00Z"),
      play("fan", "e2", "2026-03-03T12:00:00Z"),
      play("fan", "e3", "2026-03-04T12:00:00Z"),
      play("other", "e0", "2026-01-20T12:00:00Z"),
      // One viewing in two sittings
      play("repeat", "film", "2026-04-01T18:00:00Z"),
      play("repeat", "film", "2026-04-02T18:00:00Z", { completed: true }),
      // Two viewings, one of them in two sittings
      play("repeat", "twice", "2026-04-03T18:00:00Z"),
      play("repeat", "twice", "2026-04-04T18:00:00Z", { completed: true }),
      play("repeat", "twice", "2026-05-04T18:00:00Z", {
        completed: true,
        playDuration: 1.9 * HOUR,
      }),
      // Watched once, then opened again at the end
      play("repeat", "credits", "2026-04-05T18:00:00Z", {
        completed: true,
        playDuration: 2 * HOUR,
      }),
      play("repeat", "credits", "2026-04-05T21:00:00Z", {
        completed: true,
        playDuration: 60,
      }),
      // Given up on three times
      ...[6, 7, 8].map((day) =>
        play("repeat", "sampled", `2026-04-0${day}T18:00:00Z`, {
          playDuration: 240,
        }),
      ),
      // Imports from Jellystat never say that a play was finished
      ...[10, 20].map((day) =>
        play("repeat", "imported", `2026-04-${day}T18:00:00Z`, {
          completed: false,
          playDuration: 2 * HOUR,
        }),
      ),
    ]);
    await db.insert(activities).values(
      ["2026-01-09T23:30:00Z", "2026-07-04T22:30:00Z"].map((date) => ({
        id: crypto.randomUUID(),
        serverId,
        userId: id("night"),
        name: "Playing",
        type: "VideoPlayback",
        date: new Date(date),
        severity: "Information",
      })),
    );
  });

  afterAll(async () => {
    if (serverId) await db.delete(servers).where(eq(servers.id, serverId));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  test("counts days in the server's time zone", async () => {
    const range = {
      serverId,
      startDate: "2026-01-10",
      endDate: "2026-01-10",
    };
    const userId = id("night");
    expect(Object.keys(await getWatchTimePerType(range))).toEqual([
      "2026-01-10-movie",
    ]);
    expect(Object.keys(await getWatchTimeByLibrary(range))).toEqual([
      `2026-01-10-${id("movies")}`,
    ]);
    expect(await getUserActivityPerDay(range)).toEqual({ "2026-01-10": 1 });
    expect(await getTotalWatchTime({ ...range, userId })).toBe(HOUR);
    expect(await getMostWatchedDay({ ...range, userId })).toEqual({
      date: "2026-01-10",
      watchTime: HOUR,
    });
    expect(await getMostActiveUsersDay(range)).toEqual({
      date: "2026-01-10",
      activeUsers: 1,
    });
    expect(
      (await getMostWatchedItems({ ...range, userId })).Movie[0]
        ?.totalPlayCount,
    ).toBe(1);
    // A day in the chart opens the history of that day
    for (const { data } of [
      await getHistory(serverId, 1, 50, undefined, undefined, undefined, range),
      await getUserHistory(serverId, userId, range),
    ]) {
      expect(data.map((row) => row.session.startTime)).toEqual([
        new Date("2026-01-09T23:30:00Z"),
      ]);
    }
    const history = await getTranscodingStatisticsOverTime(
      serverId,
      range.startDate,
      range.endDate,
      userId,
    );
    expect(history.map((day) => day.date)).toEqual(["2026-01-10"]);
  });

  test("counts hours, weekdays and months there in winter and summer", async () => {
    const userId = id("night");
    expect(await getWatchTimePerHour({ serverId, userId })).toEqual([
      { hour: 0, watchTime: 4 * HOUR },
    ]);
    // 1 and 11 January 2026 are a Thursday and a Sunday, 5 July is a Sunday
    const weekDays = await getWatchTimePerWeekDay({ serverId, userId });
    expect(weekDays.filter((day) => day.watchTime > 0)).toEqual([
      { day: "Thursday", watchTime: HOUR },
      { day: "Saturday", watchTime: HOUR },
      { day: "Sunday", watchTime: 2 * HOUR },
    ]);
    expect(await getUserHourHistogram(serverId, userId)).toEqual({ 0: 2 });
    const months = await getItemWatchCountByMonth({
      itemId: id("film"),
      serverId,
      userId,
    });
    expect(months.map((row) => [Number(row.year), Number(row.month)])).toEqual([
      [2026, 1],
      [2026, 7],
    ]);
    expect((await getUserWatchStats({ serverId, userId })).longest_streak).toBe(
      2,
    );
  });

  test("starts the Wrapped year at midnight there", async () => {
    const params = {
      serverId,
      userId: id("night"),
      year: 2026,
      viewerUserId: undefined,
    };
    expect((await getWrappedOverview(params)).totalPlays).toBe(4);
    expect(await getAvailableWrappedYears(serverId, params.userId)).toEqual([
      2026,
    ]);
    const patterns = await getWrappedActivityPatterns(params);
    expect(patterns.calendarHeatmap.map((day) => day.date)).toEqual([
      "2026-01-01",
      "2026-01-10",
      "2026-01-11",
      "2026-07-05",
    ]);
    expect(patterns.peakHour).toBe(0);
    expect(patterns.peakWeekday).toBe("Sunday");
    expect(patterns.longestStreak).toBe(2);
  });

  test("credits people with the episodes they are in", async () => {
    const plays = (rows: { name: string; totalPlayCount: number }[]) =>
      Object.fromEntries(rows.map((row) => [row.name, row.totalPlayCount]));
    // e3 has no credits of its own, so it goes by those of the show
    const actors = { star: 4, guest: 3 };
    const directors = { maker: 2, helper: 2 };
    for (const getTop of [getTopPeopleByWatchTime, getTopPeopleByPlayCount]) {
      expect(plays(await getTop(serverId, "Actor", "Series"))).toEqual({
        ...actors,
        helper: 1,
      });
      expect(plays(await getTop(serverId, "Director", "Series"))).toEqual(
        directors,
      );
    }
    const wrapped = await getWrappedPeopleStats({
      serverId,
      userId: id("fan"),
      year: 2026,
      viewerUserId: undefined,
    });
    expect(plays(wrapped.topActors)).toEqual(actors);
    expect(plays(wrapped.topDirectors)).toEqual(directors);
    const pairs = await getTopDirectorActorCombinations(serverId, "Series");
    expect(
      Object.fromEntries(
        pairs.map((pair) => [
          `${pair.directorName} ${pair.actorName}`,
          pair.totalPlayCount,
        ]),
      ),
    ).toEqual({
      "maker star": 2,
      "maker guest": 1,
      "helper star": 2,
      "helper guest": 2,
    });
  });

  test("adds up each play once on a person's page", async () => {
    const guest = await getActorDetails({ serverId, actorId: id("guest") });
    expect(guest?.totalViews).toBe(3);
    expect(guest?.totalWatchTime).toBe(3 * HOUR);
    expect(
      Object.fromEntries(
        guest?.items.map(({ item, totalViews }) => [item.name, totalViews]) ??
          [],
      ),
    ).toEqual({ Show: 3, Two: 2 });

    // Directed and wrote the same episode
    const helper = await getActorDetails({ serverId, actorId: id("helper") });
    expect(helper?.items).toHaveLength(1);
    expect(helper?.totalItems).toBe(1);
    expect(helper?.items[0]?.totalViews).toBe(2);
    // One more is of an episode that left the library
    expect(helper?.totalViews).toBe(3);
  });

  test("counts a rewatch only when it was watched through again", async () => {
    const stats = await getWrappedRewatchStats({
      serverId,
      userId: id("repeat"),
      year: 2026,
      viewerUserId: undefined,
    });
    expect(
      Object.fromEntries(
        stats.topRewatchedItems.map((item) => [item.itemName, item.playCount]),
      ),
    ).toEqual({ Twice: 2, Imported: 2 });
    expect(stats.totalRewatches).toBe(2);
    // Six viewings: Film and Credits once, the other two twice
    expect(stats.rewatchPercentage).toBe(33);
  });

  test("uses the show's genres for episodes without any", async () => {
    const userId = id("fan");
    const genres = await getUserGenreStats({ serverId, userId });
    expect(
      Object.fromEntries(genres.map((row) => [row.genre, row.playCount])),
    ).toEqual({ Anime: 2, Comedy: 2 });
    const wrapped = await getWrappedGenreStats({
      serverId,
      userId,
      year: 2026,
      viewerUserId: undefined,
    });
    expect(
      Object.fromEntries(
        wrapped.topGenres.map((row) => [row.genre, row.playCount]),
      ),
    ).toEqual({ Anime: 2, Comedy: 2 });
  });

  test("knows a watched series by its present ID", async () => {
    const recommended = await getSimilarSeries({
      serverId,
      userId: id("fan"),
      limit: 10,
    });
    expect(recommended.map(({ item }) => item.name)).toEqual(["Alike"]);
  });

  test("finds an item under every library it is in", async () => {
    const names = async (library: string) =>
      (
        await getLibraryItemsWithStats({ serverId, libraryIds: id(library) })
      ).data.map((row) => row.item.name);
    expect(await names("kids")).toEqual(["Film"]);
    expect(await names("movies")).toContain("Film");
    expect(await names("shows")).not.toContain("Film");
  });
});
