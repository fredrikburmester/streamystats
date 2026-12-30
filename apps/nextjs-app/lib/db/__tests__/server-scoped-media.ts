import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  itemPeople,
  items,
  libraries,
  people,
  type Server,
  servers,
  sessions,
  users,
  watchlists,
} from "@streamystats/database";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { NextRequest } from "next/server";

mock.module("server-only", () => ({}));
mock.module("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
let signedInServerId = 0;
mock.module("@/lib/session", () => ({
  getSession: async () => ({
    id: "admin",
    name: "Admin",
    serverId: signedInServerId,
    isAdmin: true,
  }),
}));
const { getItemDetails, getPlayedItemIds, getSeasonsAndEpisodes } =
  await import("../items");
const { getItemHistory } = await import("../history");
const { getLibraryItemsWithStats } = await import("../library-statistics");
const { getMostWatchedItems, getWatchTimeByLibrary } = await import(
  "../statistics"
);
const { getActorDetails } = await import("../actors");
const { addItemToWatchlist, getWatchlistWithItems } = await import(
  "../watchlists"
);
const { GET: getViewers } = await import(
  "@/app/api/servers/[serverId]/items/[itemId]/viewers/route"
);

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)("media queries with overlapping Jellyfin IDs", () => {
  const suffix = crypto.randomUUID();
  const libraryId = `library-${suffix}`;
  const seriesId = `series-${suffix}`;
  const episodeId = `episode-${suffix}`;
  const personId = `person-${suffix}`;
  let fixtures: Server[] = [];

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
    fixtures = await db
      .insert(servers)
      .values([
        {
          name: "Query A",
          url: `http://query-a.invalid/${suffix}`,
          apiKey: "fixture",
        },
        {
          name: "Query B",
          url: `http://query-b.invalid/${suffix}`,
          apiKey: "fixture",
        },
      ])
      .returning();
    for (const [index, server] of fixtures.entries()) {
      await db.insert(libraries).values({
        serverId: server.id,
        id: libraryId,
        name: server.name,
        type: "tvshows",
      });
      await db.insert(users).values({
        serverId: server.id,
        id: `user-${server.id}`,
        name: "Fixture",
      });
      await db.insert(items).values([
        {
          serverId: server.id,
          id: seriesId,
          libraryId,
          name: server.name,
          type: "Series",
          isFolder: true,
          rawData: {},
        },
        {
          serverId: server.id,
          id: episodeId,
          libraryId,
          name: `${server.name} episode`,
          type: "Episode",
          seriesId,
          parentId: seriesId,
          parentIndexNumber: 1,
          indexNumber: 1,
          isFolder: false,
          rawData: {},
        },
      ]);
      await db.insert(sessions).values({
        id: `session-${server.id}`,
        serverId: server.id,
        userId: `user-${server.id}`,
        userName: "Fixture",
        itemId: episodeId,
        seriesId,
        playDuration: (index + 1) * 120,
        startTime: new Date("2026-01-01T12:00:00Z"),
        percentComplete: 100,
        completed: true,
        isPaused: false,
        isMuted: false,
        isActive: false,
        rawData: {},
      });
      await db
        .insert(people)
        .values({ id: personId, serverId: server.id, name: server.name });
      await db.insert(itemPeople).values({
        itemId: seriesId,
        serverId: server.id,
        personId,
        type: "Actor",
      });
    }
  }, 30_000);

  afterAll(async () => {
    for (const server of fixtures)
      await db.delete(servers).where(eq(servers.id, server.id));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  async function viewerIds(serverId: number, itemId: string) {
    signedInServerId = serverId;
    const response = await getViewers(
      new NextRequest("http://streamystats.invalid/viewers"),
      { params: Promise.resolve({ serverId: String(serverId), itemId }) },
    );
    expect(response.status).toBe(200);
    const body: {
      data: { user: { id: string } }[];
      pagination: { total: number };
    } = await response.json();
    expect(body.pagination.total).toBe(body.data.length);
    return body.data.map((viewer) => viewer.user.id).sort();
  }

  test("the viewers list shows only the requested server's viewers", async () => {
    for (const server of fixtures) {
      for (const itemId of [seriesId, episodeId]) {
        expect(await viewerIds(server.id, itemId)).toEqual([
          `user-${server.id}`,
        ]);
      }
    }
  });

  test("an excluded user is left out of the item page and its viewers list", async () => {
    const [server] = fixtures;
    if (!server) throw new Error("Missing fixture server");
    const userId = `user-${server.id}`;
    const excludedId = `excluded-${suffix}`;
    await db
      .insert(users)
      .values({ serverId: server.id, id: excludedId, name: "Excluded" });
    await db.insert(sessions).values({
      id: `session-${excludedId}`,
      serverId: server.id,
      userId: excludedId,
      userName: "Excluded",
      itemId: episodeId,
      seriesId,
      playDuration: 5000,
      startTime: new Date("2026-03-01T12:00:00Z"),
      percentComplete: 10,
      completed: false,
      isPaused: false,
      isMuted: false,
      isActive: false,
      rawData: {},
    });

    try {
      const before = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(before?.totalViews).toBe(2);
      expect(await viewerIds(server.id, seriesId)).toEqual(
        [excludedId, userId].sort(),
      );

      await db
        .update(servers)
        .set({ excludedUserIds: [excludedId] })
        .where(eq(servers.id, server.id));

      const details = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(details?.totalViews).toBe(1);
      expect(details?.totalWatchTime).toBe(120);
      expect(details?.completionRate).toBe(100);
      expect(details?.lastWatched).toBe("2026-01-01T12:00:00.000000Z");
      expect(details?.watchHistory).toHaveLength(1);
      expect(details?.watchCountByMonth).toHaveLength(1);
      expect(details?.usersWatched.map((viewer) => viewer.user.id)).toEqual([
        userId,
      ]);
      expect(await viewerIds(server.id, seriesId)).toEqual([userId]);

      await db
        .update(servers)
        .set({ excludedUserIds: [excludedId, userId] })
        .where(eq(servers.id, server.id));
      const allExcluded = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(allExcluded?.episodeStats?.watchedEpisodes).toBe(0);
      expect(await viewerIds(server.id, seriesId)).toEqual([]);
    } finally {
      await db
        .update(servers)
        .set({ excludedUserIds: [] })
        .where(eq(servers.id, server.id));
      await db.delete(users).where(eq(users.id, excludedId));
      await db.delete(sessions).where(eq(sessions.id, `session-${excludedId}`));
    }
  });

  test("an item in an excluded library keeps the numbers on its own page", async () => {
    const [server] = fixtures;
    if (!server) throw new Error("Missing fixture server");
    await db
      .update(servers)
      .set({ excludedLibraryIds: [libraryId] })
      .where(eq(servers.id, server.id));
    try {
      const details = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(details?.totalViews).toBe(1);
      expect(await viewerIds(server.id, seriesId)).toEqual([
        `user-${server.id}`,
      ]);
    } finally {
      await db
        .update(servers)
        .set({ excludedLibraryIds: [] })
        .where(eq(servers.id, server.id));
    }
  });

  test("item details and episode lists use the requested server", async () => {
    for (const [index, server] of fixtures.entries()) {
      const details = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(details?.item.name).toBe(server.name);
      expect(details?.totalViews).toBe(1);
      expect(details?.totalWatchTime).toBe((index + 1) * 120);
      const seasons = await getSeasonsAndEpisodes({
        serverId: server.id,
        seriesId,
      });
      expect(seasons[0]?.episodes.map((item) => item.serverId)).toEqual([
        server.id,
      ]);
    }
  });

  test("history joins do not duplicate or leak the other server's metadata", async () => {
    for (const server of fixtures) {
      const history = await getItemHistory(server.id, episodeId);
      expect(history.data).toHaveLength(1);
      expect(history.data[0]?.item?.name).toBe(`${server.name} episode`);
    }
  });

  test("library and most-watched aggregation count only the selected server", async () => {
    for (const [index, server] of fixtures.entries()) {
      const library = await getLibraryItemsWithStats({
        serverId: server.id,
        libraryId,
      });
      expect(library.data).toHaveLength(2);
      const episode = library.data.find((entry) => entry.item.id === episodeId);
      expect(Number(episode?.total_watch_time)).toBe((index + 1) * 120);
      const mostWatched = await getMostWatchedItems({ serverId: server.id });
      expect(mostWatched.Episode).toHaveLength(1);
      expect(mostWatched.Series).toHaveLength(1);
      expect(
        Object.values(mostWatched)
          .flat()
          .every((entry) => entry.serverId === server.id),
      ).toBe(true);
      const totals = await getWatchTimeByLibrary({
        serverId: server.id,
        startDate: "2026-01-01",
        endDate: "2026-01-02",
      });
      expect(JSON.stringify(totals)).toContain(server.name);
      expect(JSON.stringify(totals)).not.toContain(
        fixtures.find((other) => other.id !== server.id)?.name ?? "missing",
      );
    }
  });

  test("actor episode statistics and watchlist item joins remain isolated", async () => {
    for (const [index, server] of fixtures.entries()) {
      const actor = await getActorDetails({
        serverId: server.id,
        actorId: personId,
      });
      expect(actor?.items).toHaveLength(1);
      expect(actor?.items[0]?.totalWatchTime).toBe((index + 1) * 120);
      const userId = `user-${server.id}`;
      const [list] = await db
        .insert(watchlists)
        .values({ serverId: server.id, userId, name: "Fixture" })
        .returning();
      if (!list) throw new Error("Missing watchlist");
      const added = await addItemToWatchlist({
        watchlistId: list.id,
        userId,
        itemId: seriesId,
      });
      expect(added?.serverId).toBe(server.id);
      const loaded = await getWatchlistWithItems({
        watchlistId: list.id,
        userId,
      });
      expect(loaded?.items).toHaveLength(1);
      expect(loaded?.items[0]?.item.name).toBe(server.name);
    }
  });

  // Runs after the aggregation tests above because it adds items and plays.
  test("a season adds up the plays of its own episodes only", async () => {
    const seasonId = `season-${suffix}`;
    const otherSeasonId = `other-season-${suffix}`;
    const emptySeasonId = `empty-season-${suffix}`;
    const seasonEpisodes = [
      { id: `s2e1-${suffix}`, seasonId, playDuration: 100 },
      { id: `s2e2-${suffix}`, seasonId, playDuration: 200 },
      { id: `s3e1-${suffix}`, seasonId: otherSeasonId, playDuration: 4000 },
    ];

    for (const [index, server] of fixtures.entries()) {
      await db.insert(items).values(
        [seasonId, otherSeasonId, emptySeasonId].map((id) => ({
          serverId: server.id,
          id,
          libraryId,
          name: id,
          type: "Season",
          seriesId,
          isFolder: true,
          rawData: {},
        })),
      );
      for (const episode of seasonEpisodes) {
        await db.insert(items).values({
          serverId: server.id,
          id: episode.id,
          libraryId,
          name: episode.id,
          type: "Episode",
          seriesId,
          seasonId: episode.seasonId,
          isFolder: false,
          rawData: {},
        });
        await db.insert(sessions).values({
          id: `session-${episode.id}-${server.id}`,
          serverId: server.id,
          userId: `user-${server.id}`,
          userName: "Fixture",
          itemId: episode.id,
          seriesId,
          playDuration: (index + 1) * episode.playDuration,
          startTime: new Date("2026-02-01T12:00:00Z"),
          percentComplete: 50,
          completed: false,
          isPaused: false,
          isMuted: false,
          isActive: false,
          rawData: {},
        });
      }
    }

    for (const [index, server] of fixtures.entries()) {
      for (const userId of [undefined, `user-${server.id}`]) {
        const season = await getItemDetails({
          serverId: server.id,
          itemId: seasonId,
          userId,
        });
        expect(season?.totalViews).toBe(2);
        expect(season?.totalWatchTime).toBe((index + 1) * 300);
        expect(season?.completionRate).toBe(50);
        expect(season?.firstWatched).toBe("2026-02-01T12:00:00.000000Z");
        expect(season?.lastWatched).toBe("2026-02-01T12:00:00.000000Z");
        expect(season?.usersWatched).toHaveLength(1);
        expect(season?.usersWatched[0]?.watchCount).toBe(2);
        expect(season?.watchHistory).toHaveLength(2);
        expect(season?.watchCountByMonth[0]?.watchCount).toBe(2);
      }

      const empty = await getItemDetails({
        serverId: server.id,
        itemId: emptySeasonId,
      });
      expect(empty?.totalViews).toBe(0);
      expect(empty?.watchHistory).toEqual([]);

      const series = await getItemDetails({
        serverId: server.id,
        itemId: seriesId,
      });
      expect(series?.totalViews).toBe(4);

      const withoutSeries = await getPlayedItemIds({
        serverId: server.id,
        item: { id: seasonId, type: "Season", seriesId: null },
      });
      expect(withoutSeries.sort()).toEqual(
        [`s2e1-${suffix}`, `s2e2-${suffix}`].sort(),
      );
    }
  });

  // Runs last because it adds an episode the aggregation tests above would count.
  test("a replaced episode version is left out of the season list", async () => {
    const server = fixtures[0];
    if (!server) throw new Error("Missing fixture server");
    const replacedId = `replaced-episode-${suffix}`;
    await db.insert(items).values({
      serverId: server.id,
      id: replacedId,
      libraryId,
      name: `${server.name} replaced episode`,
      type: "Episode",
      seriesId,
      parentId: seriesId,
      parentIndexNumber: 1,
      indexNumber: 1,
      isFolder: false,
      rawData: {},
      deletedAt: new Date("2026-01-02T12:00:00Z"),
    });

    const seasons = await getSeasonsAndEpisodes({
      serverId: server.id,
      seriesId,
    });
    expect(seasons[0]?.episodes.map((item) => item.id)).toEqual([episodeId]);

    const withDeleted = await getSeasonsAndEpisodes({
      serverId: server.id,
      seriesId,
      includeDeleted: true,
    });
    expect(withDeleted[0]?.episodes.map((item) => item.id).sort()).toEqual(
      [episodeId, replacedId].sort(),
    );
  });
});
