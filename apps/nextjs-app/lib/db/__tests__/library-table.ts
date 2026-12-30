import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  itemLibraries,
  items,
  libraries,
  type NewSession,
  servers,
  sessions,
  users,
} from "@streamystats/database";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";

mock.module("server-only", () => ({}));
const { getItemDetails } = await import("../items");
const { getLibraryItemsWithStats } = await import("../library-statistics");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

type TableQuery = Omit<
  Parameters<typeof getLibraryItemsWithStats>[0],
  "serverId" | "page"
>;

interface FixtureItem {
  id: string;
  libraryId: string;
  name: string;
  type: "Movie" | "Series" | "Season" | "Episode";
  seriesId: string | null;
  seasonId: string | null;
  officialRating: string | null;
  communityRating: number | null;
  runtimeTicks: number | null;
  genres: string[] | null;
  deletedAt: Date | null;
}

interface FixturePlay {
  itemId: string;
  userId: string | null;
  playDuration: number | null;
  startTime: Date;
}

interface Totals {
  watchTime: number;
  watchCount: number;
  viewers: number;
}

describe.skipIf(!testUrl)("library table", () => {
  const suffix = crypto.randomUUID();
  const moviesId = `movies-${suffix}`;
  const showsId = `shows-${suffix}`;
  const kidsId = `kids-${suffix}`;
  // One length for all, so that Postgres and JavaScript order them alike
  const itemId = (kind: "m" | "s", ...numbers: [number, number?, number?]) =>
    `${kind}${[0, 1, 2].map((n) => String(numbers[n] ?? 99).padStart(2, "0")).join("")}-${suffix}`;
  const alsoInKidsId = itemId("m", 1);
  const fixtureItems: FixtureItem[] = [];
  const serverIds: number[] = [];
  const playsByServer = new Map<number, FixturePlay[]>();

  const addItem = (
    item: Pick<FixtureItem, "id" | "libraryId" | "type"> & Partial<FixtureItem>,
  ) => {
    const n = fixtureItems.length;
    fixtureItems.push({
      // Few distinct values, so that most rows tie in every sort
      name: `title ${n % 4}`,
      seriesId: null,
      seasonId: null,
      officialRating: n % 3 === 0 ? null : `r${n % 2}`,
      communityRating: n % 3 === 1 ? null : 5 + (n % 5),
      runtimeTicks: n % 5 === 0 ? null : (n % 3) + 1,
      genres: [null, [], ["drama"], ["action", "drama"]][n % 4] ?? null,
      deletedAt: null,
      ...item,
    });
  };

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

    for (let movie = 0; movie < 45; movie++) {
      addItem({
        id: itemId("m", movie),
        libraryId: moviesId,
        type: "Movie",
        deletedAt: movie === 7 ? new Date("2026-02-01T00:00:00Z") : null,
      });
    }
    for (let series = 0; series < 4; series++) {
      const seriesId = itemId("s", series);
      const libraryId = series === 3 ? kidsId : showsId;
      addItem({ id: seriesId, libraryId, type: "Series" });
      for (let season = 0; season < 2; season++) {
        const seasonId = itemId("s", series, season);
        addItem({ id: seasonId, libraryId, type: "Season", seriesId });
        for (let episode = 0; episode < 6; episode++) {
          addItem({
            id: itemId("s", series, season, episode),
            libraryId,
            type: "Episode",
            seriesId,
            seasonId,
            // A deleted episode's plays still count for its series
            deletedAt: episode === 5 ? new Date("2026-02-01T00:00:00Z") : null,
          });
        }
      }
    }

    // The same Jellyfin IDs on both servers, with different plays
    for (const index of [0, 1]) {
      const [server] = await db
        .insert(servers)
        .values({
          name: `Table ${index}`,
          url: `http://table-${index}.invalid/${suffix}`,
          apiKey: "fixture",
        })
        .returning();
      if (!server) throw new Error("Missing server");
      const serverId = server.id;
      serverIds.push(serverId);
      await db.insert(libraries).values([
        { serverId, id: moviesId, name: "Movies", type: "movies" },
        { serverId, id: showsId, name: "Shows", type: "tvshows" },
        { serverId, id: kidsId, name: "Kids", type: "tvshows" },
      ]);
      const userIds = [0, 1, 2].map((n) => `u${n}-${serverId}-${suffix}`);
      await db.insert(users).values([
        ...userIds.map((id) => ({ serverId, id, name: id })),
        {
          serverId,
          id: `restricted-${serverId}-${suffix}`,
          name: "Restricted",
          enableAllFolders: false,
          enabledFolders: [kidsId],
        },
      ]);
      await db.insert(items).values(
        fixtureItems.map((item) => ({
          ...item,
          serverId,
          isFolder: item.type === "Series" || item.type === "Season",
          rawData: {},
        })),
      );
      await db
        .insert(itemLibraries)
        .values({ serverId, itemId: alsoInKidsId, libraryId: kidsId });

      const plays: FixturePlay[] = [];
      for (const [n, item] of fixtureItems.entries()) {
        // Marking a series as watched can save a play on the series itself,
        // which its own page doesn't count either
        const playCount = item.type === "Series" ? 1 : (n * (index + 1)) % 4;
        for (let play = 0; play < playCount; play++) {
          plays.push({
            itemId: item.id,
            userId: userIds[(n + play) % 4] ?? null,
            playDuration: (n + play) % 7 === 0 ? null : 60 * ((n % 3) + 1),
            startTime: new Date(Date.UTC(2026, 0, 1 + n, play)),
          });
        }
      }
      playsByServer.set(serverId, plays);
      await db.insert(sessions).values(
        plays.map(
          (play, n): NewSession => ({
            ...play,
            id: `play-${serverId}-${n}-${suffix}`,
            serverId,
            userName: "Fixture",
            completed: true,
            isPaused: false,
            isMuted: false,
            isActive: false,
            rawData: {},
          }),
        ),
      );
    }
  }, 30_000);

  afterAll(async () => {
    for (const serverId of serverIds)
      await db.delete(servers).where(eq(servers.id, serverId));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  function getTotals(serverId: number, item: FixtureItem): Totals {
    const playedIds = new Set(
      item.type === "Series" || item.type === "Season"
        ? fixtureItems
            .filter(
              (other) =>
                other.type === "Episode" &&
                (item.type === "Series" ? other.seriesId : other.seasonId) ===
                  item.id,
            )
            .map((episode) => episode.id)
        : [item.id],
    );
    const plays = (playsByServer.get(serverId) ?? []).filter((play) =>
      playedIds.has(play.itemId),
    );
    return {
      watchTime: plays.reduce((sum, play) => sum + (play.playDuration ?? 0), 0),
      watchCount: plays.length,
      viewers: new Set(plays.flatMap((play) => play.userId ?? [])).size,
    };
  }

  const sortValues: Record<
    string,
    (item: FixtureItem, totals: Totals) => string | number | null
  > = {
    name: (item) => item.name,
    total_watch_time: (_item, totals) => totals.watchTime,
    watch_count: (_item, totals) => totals.watchCount,
    official_rating: (item) => item.officialRating,
    community_rating: (item) => item.communityRating,
    runtime: (item) => item.runtimeTicks,
    genres: (item) => item.genres?.join(", ") || null,
  };

  function getExpectedRows({
    serverId,
    query,
    isListed,
  }: {
    serverId: number;
    query: TableQuery;
    isListed: (item: FixtureItem) => boolean;
  }) {
    const sortValue = sortValues[query.sortBy ?? "total_watch_time"];
    if (!sortValue) throw new Error(`Unknown sort ${query.sortBy}`);
    const direction = !query.sortBy || query.sortOrder === "desc" ? -1 : 1;
    return fixtureItems
      .filter((item) => !item.deletedAt && isListed(item))
      .map((item) => {
        const totals = getTotals(serverId, item);
        return { id: item.id, ...totals, value: sortValue(item, totals) };
      })
      .sort((a, b) => {
        if (a.value !== b.value) {
          if (a.value === null) return 1;
          if (b.value === null) return -1;
          return a.value < b.value ? -direction : direction;
        }
        return a.id < b.id ? -1 : 1;
      })
      .map(({ value: _value, ...row }) => row);
  }

  async function readAllPages(serverId: number, query: TableQuery) {
    const rows: ({ id: string } & Totals)[] = [];
    let page = 1;
    let totalPages = 1;
    let totalItems = 0;
    do {
      const result = await getLibraryItemsWithStats({
        ...query,
        serverId,
        page: String(page),
      });
      totalPages = result.total_pages;
      totalItems = Number(result.total_items);
      rows.push(
        ...result.data.map((row) => ({
          id: row.item_id,
          watchTime: row.total_watch_time,
          watchCount: row.watch_count,
          viewers: row.unique_viewers,
        })),
      );
      page++;
    } while (page <= totalPages);
    expect(totalItems).toBe(rows.length);
    return rows;
  }

  const filters: {
    name: string;
    query: TableQuery;
    isListed: (item: FixtureItem) => boolean;
  }[] = [
    { name: "no filter", query: {}, isListed: () => true },
    {
      name: "a search",
      query: { search: "Title 1" },
      isListed: (item) => item.name === "title 1",
    },
    {
      name: "a type",
      query: { type: "Series" },
      isListed: (item) => item.type === "Series",
    },
    {
      name: "a library",
      query: { libraryIds: `${showsId},${kidsId}` },
      isListed: (item) =>
        item.libraryId !== moviesId || item.id === alsoInKidsId,
    },
    {
      name: "a search without hits",
      query: { search: "nothing" },
      isListed: () => false,
    },
  ];

  const sorts: TableQuery[] = [
    {},
    ...Object.keys(sortValues).flatMap((sortBy) =>
      ["asc", "desc"].map((sortOrder) => ({ sortBy, sortOrder })),
    ),
  ];

  for (const filter of filters) {
    test(`every sort lists each row once, with its totals: ${filter.name}`, async () => {
      // One server will do once the unfiltered lists have kept them apart
      const listed = filter.name === "no filter" ? serverIds : [serverIds[0]];
      for (const serverId of listed) {
        if (serverId === undefined) throw new Error("Missing server");
        for (const sort of sorts) {
          const query = { ...filter.query, ...sort };
          expect(await readAllPages(serverId, query)).toEqual(
            getExpectedRows({ serverId, query, isListed: filter.isListed }),
          );
        }
      }
    }, 30_000);
  }

  test("a viewer only gets the libraries they can open", async () => {
    const [serverId] = serverIds;
    if (serverId === undefined) throw new Error("Missing server");
    for (const sort of sorts) {
      const query = { ...sort, userId: `restricted-${serverId}-${suffix}` };
      expect(await readAllPages(serverId, query)).toEqual(
        getExpectedRows({
          serverId,
          query,
          isListed: (item) =>
            item.libraryId === kidsId || item.id === alsoInKidsId,
        }),
      );
    }
  }, 30_000);

  test("an excluded library is left out", async () => {
    const [serverId] = serverIds;
    if (serverId === undefined) throw new Error("Missing server");
    await db
      .update(servers)
      .set({ excludedLibraryIds: [showsId] })
      .where(eq(servers.id, serverId));
    try {
      expect(await readAllPages(serverId, {})).toEqual(
        getExpectedRows({
          serverId,
          query: {},
          isListed: (item) => item.libraryId !== showsId,
        }),
      );
    } finally {
      await db
        .update(servers)
        .set({ excludedLibraryIds: [] })
        .where(eq(servers.id, serverId));
    }
  });

  test("a series and a season have the watch time of their own page", async () => {
    for (const serverId of serverIds) {
      const { data } = await getLibraryItemsWithStats({ serverId });
      const folders = data.filter((row) => row.item.isFolder);
      expect(folders.length).toBeGreaterThan(0);
      for (const row of folders) {
        const details = await getItemDetails({ serverId, itemId: row.item_id });
        expect(row.total_watch_time).toBe(details?.totalWatchTime ?? 0);
        expect(row.total_watch_time).toBeGreaterThan(0);
      }
    }
  }, 30_000);
});
