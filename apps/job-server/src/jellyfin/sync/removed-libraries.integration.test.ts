import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { fileURLToPath } from "node:url";
import { and, asc, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import {
  closeConnection,
  db,
  hiddenRecommendations,
  isCurrentLibrary,
  itemLibraries,
  items,
  libraries,
  servers,
  sessions,
  users,
  watchlistItems,
  watchlists,
  type Server,
} from "@streamystats/database";
import {
  JellyfinClient,
  type JellyfinBaseItemDto,
  type JellyfinLibrary,
} from "../client";
import { cleanupDeletedItems } from "./deleted-items";
import { performFullSync } from "./index";
import { syncItems, syncRecentlyAddedItems } from "./items";
import { syncLibraries } from "./libraries";

// Use a dedicated database: this suite runs migrations.
const testDatabaseUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;

const toMinimal = (item: JellyfinBaseItemDto) => ({
  Id: item.Id,
  Name: item.Name ?? "",
  Type: item.Type,
  ProviderIds: item.ProviderIds,
  SeriesName: item.SeriesName,
  ProductionYear: item.ProductionYear,
  ParentIndexNumber: item.ParentIndexNumber,
  IndexNumber: item.IndexNumber,
});

describe.skipIf(!testDatabaseUrl)("libraries removed from Jellyfin", () => {
  let server: Server;
  let userId: string;
  const film: JellyfinBaseItemDto = {
    Id: "film",
    Name: "Film",
    Type: "Movie",
    IsFolder: false,
    LocationType: "FileSystem",
    Etag: "film-etag",
    ProviderIds: { Tmdb: "1" },
  };
  const other: JellyfinBaseItemDto = {
    ...film,
    Id: "other",
    Name: "Other",
    Etag: "other-etag",
    ProviderIds: { Tmdb: "2" },
  };
  // What Jellyfin has: the items of each library by library id
  let jellyfin: Map<string, JellyfinBaseItemDto[]>;
  // Libraries that exist, and that the library list leaves out
  let unlisted: Set<string>;

  const listing = (libraryId: string) => {
    const listed = jellyfin.get(libraryId);
    if (!listed) throw new Error(`Invalid parent id: ${libraryId}`);
    return listed;
  };

  beforeAll(async () => {
    if (
      !testDatabaseUrl ||
      !new URL(testDatabaseUrl).pathname.endsWith("_test")
    ) {
      throw new Error(
        "STREAMYSTATS_TEST_DATABASE_URL must name a dedicated database ending in _test",
      );
    }
    await closeConnection();
    process.env.DATABASE_URL = testDatabaseUrl;
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/drizzle", import.meta.url),
      ),
    });
  }, 30_000);

  async function createServer() {
    const suffix = crypto.randomUUID();
    const [created] = await db
      .insert(servers)
      .values({
        name: "removed-libraries-test",
        url: `http://removed-libraries-test.invalid/${suffix}`,
        apiKey: "test-only",
      })
      .returning();
    if (!created) throw new Error("Failed to create test server");
    const user = `user-${suffix}`;
    await db
      .insert(users)
      .values({ id: user, name: "Viewer", serverId: created.id });
    return { server: created, userId: user };
  }

  beforeEach(async () => {
    ({ server, userId } = await createServer());
    jellyfin = new Map([
      ["movies", [film]],
      ["shows", [other]],
    ]);
    unlisted = new Set();
    spyOn(JellyfinClient.prototype, "getLibraries").mockImplementation(
      async () =>
        Array.from(jellyfin.keys())
          .filter((id) => !unlisted.has(id))
          .map(
            (id): JellyfinLibrary => ({
              Id: id,
              Name: id,
              CollectionType: "movies",
              IsFolder: true,
              Type: "CollectionFolder",
              LocationType: "FileSystem",
            }),
          ),
    );
    spyOn(JellyfinClient.prototype, "getItemsPage").mockImplementation(
      async (libraryId: string) => {
        const listed = listing(libraryId);
        return { items: listed, totalCount: listed.length };
      },
    );
    spyOn(
      JellyfinClient.prototype,
      "getRecentlyAddedItemsByLibrary",
    ).mockImplementation(async (libraryId: string) => listing(libraryId));
    spyOn(JellyfinClient.prototype, "getAllItemsMinimal").mockImplementation(
      async (libraryId: string) => listing(libraryId).map(toMinimal),
    );
    spyOn(JellyfinClient.prototype, "isServerHealthy").mockResolvedValue(true);
    spyOn(JellyfinClient.prototype, "getUsers").mockResolvedValue([]);
    spyOn(JellyfinClient.prototype, "getActivities").mockResolvedValue([]);
  });

  afterEach(async () => {
    mock.restore();
    await db
      .delete(servers)
      .where(eq(servers.name, "removed-libraries-test"));
  });

  afterAll(async () => {
    await closeConnection();
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  const fullSync = async (of = server) => {
    const result = await performFullSync(of, { apiRequestDelayMs: 0 });
    expect(result.status).toBe("success");
  };

  /** A play, a watchlist entry, a hidden recommendation and an embedding. */
  async function seedHistory(of = server, user = userId) {
    await db.insert(sessions).values({
      id: `session-${user}`,
      serverId: of.id,
      userId: user,
      userName: "Viewer",
      itemId: film.Id,
      itemName: "Film",
      playDuration: 600,
      startTime: new Date("2026-01-01T12:00:00Z"),
      completed: true,
      isPaused: false,
      isMuted: false,
      isActive: false,
      rawData: {},
    });
    const [watchlist] = await db
      .insert(watchlists)
      .values({ serverId: of.id, userId: user, name: "Later" })
      .returning();
    if (!watchlist) throw new Error("Failed to create watchlist");
    await db.insert(watchlistItems).values({
      watchlistId: watchlist.id,
      serverId: of.id,
      itemId: film.Id,
    });
    await db
      .insert(hiddenRecommendations)
      .values({ serverId: of.id, userId: user, itemId: film.Id });
    await db
      .update(items)
      .set({ embedding: [1, 2, 3], processed: true })
      .where(and(eq(items.serverId, of.id), eq(items.id, film.Id)));
  }

  async function filmState(of = server) {
    const item = await db.query.items.findFirst({
      where: and(eq(items.serverId, of.id), eq(items.id, film.Id)),
    });
    const onFilm = <T extends { itemId: string | null }>(rows: T[]) =>
      rows.filter((row) => row.itemId === film.Id).length;
    return {
      libraryId: item?.libraryId,
      deleted: item ? item.deletedAt !== null : undefined,
      embedding: item?.embedding,
      plays: onFilm(
        await db
          .select({ itemId: sessions.itemId })
          .from(sessions)
          .where(eq(sessions.serverId, of.id)),
      ),
      watchlisted: onFilm(
        await db
          .select({ itemId: watchlistItems.itemId })
          .from(watchlistItems)
          .where(eq(watchlistItems.serverId, of.id)),
      ),
      hidden: onFilm(
        await db
          .select({ itemId: hiddenRecommendations.itemId })
          .from(hiddenRecommendations)
          .where(eq(hiddenRecommendations.serverId, of.id)),
      ),
    };
  }

  const history = {
    embedding: [1, 2, 3],
    plays: 1,
    watchlisted: 1,
    hidden: 1,
  };

  async function currentLibraries(of = server) {
    const rows = await db
      .select({ id: libraries.id })
      .from(libraries)
      .where(and(eq(libraries.serverId, of.id), isCurrentLibrary))
      .orderBy(asc(libraries.id));
    return rows.map((row) => row.id);
  }

  async function storedLibraries(of = server) {
    const rows = await db
      .select({ id: libraries.id })
      .from(libraries)
      .where(eq(libraries.serverId, of.id))
      .orderBy(asc(libraries.id));
    return rows.map((row) => row.id);
  }

  async function filmLibraries() {
    const rows = await db
      .select({ id: itemLibraries.libraryId })
      .from(itemLibraries)
      .where(
        and(
          eq(itemLibraries.serverId, server.id),
          eq(itemLibraries.itemId, film.Id),
        ),
      )
      .orderBy(asc(itemLibraries.libraryId));
    return rows.map((row) => row.id);
  }

  function rename() {
    jellyfin.delete("movies");
    jellyfin.set("films", [film]);
  }

  test("a rename moves the items to the new library with all their history", async () => {
    await fullSync();
    await seedHistory();
    rename();
    await fullSync();

    expect(await filmState()).toEqual({
      libraryId: "films",
      deleted: false,
      ...history,
    });
    expect(await filmLibraries()).toEqual(["films"]);
    expect(await storedLibraries()).toEqual(["films", "shows"]);
    expect((await cleanupDeletedItems(server)).metrics.itemsSoftDeleted).toBe(0);
  });

  test("the cleanup and the recent sync leave a rename to the full sync", async () => {
    await fullSync();
    await seedHistory();
    rename();
    await cleanupDeletedItems(server);
    await syncRecentlyAddedItems(server);
    expect(await filmState()).toMatchObject({ deleted: false, ...history });

    // The new library is known here, and its items aren't synced yet
    await syncLibraries(server);
    await cleanupDeletedItems(server);
    expect(await filmState()).toMatchObject({ deleted: false, ...history });
    await fullSync();
    expect(await filmState()).toMatchObject({ libraryId: "films", ...history });
  });

  test("the cleanup waits while the renamed library can't be listed or stored", async () => {
    await fullSync();
    await seedHistory();
    jellyfin.delete("movies");
    await syncLibraries(server);
    jellyfin.set("films", [film]);
    await cleanupDeletedItems(server);
    expect((await filmState()).deleted).toBe(false);

    await syncLibraries(server);
    spyOn(JellyfinClient.prototype, "getAllItemsMinimal").mockImplementation(
      async (libraryId: string) => {
        if (libraryId === "films") throw new Error("injected timeout");
        return listing(libraryId).map(toMinimal);
      },
    );
    expect((await cleanupDeletedItems(server)).status).toBe("partial");
    expect((await filmState()).deleted).toBe(false);
  });

  test("a removal soft-deletes the items, keeps their history and hides the library", async () => {
    await fullSync();
    await seedHistory();
    jellyfin.delete("movies");
    await fullSync();
    expect(await currentLibraries()).toEqual(["shows"]);
    expect(await filmState()).toMatchObject({ deleted: false, plays: 1 });

    const cleanup = await cleanupDeletedItems(server);
    expect(cleanup.status).toBe("success");
    expect(cleanup.metrics.itemsSoftDeleted).toBe(1);
    expect(await filmState()).toEqual({
      libraryId: "movies",
      deleted: true,
      ...history,
    });

    // Nothing more happens, and nothing fails, on later runs
    await fullSync();
    expect(await cleanupDeletedItems(server)).toMatchObject({
      status: "success",
      metrics: { itemsSoftDeleted: 0 },
    });
    expect(await currentLibraries()).toEqual(["shows"]);
    expect((await filmState()).plays).toBe(1);
  });

  test("a removed library that comes back works again", async () => {
    await fullSync();
    await seedHistory();
    jellyfin.delete("movies");
    await fullSync();
    await cleanupDeletedItems(server);
    expect((await filmState()).deleted).toBe(true);

    jellyfin.set("movies", [film]);
    await cleanupDeletedItems(server);
    await fullSync();
    expect(await filmState()).toEqual({
      libraryId: "movies",
      deleted: false,
      ...history,
    });
    expect(await currentLibraries()).toEqual(["movies", "shows"]);
  });

  test("plays move to a copy of the title in another library", async () => {
    await fullSync();
    await seedHistory();
    const copy = { ...film, Id: "film-copy", Etag: "copy-etag" };
    jellyfin.set("shows", [other, copy]);
    await fullSync();
    jellyfin.delete("movies");
    await fullSync();
    await cleanupDeletedItems(server);
    const [play] = await db
      .select({ itemId: sessions.itemId })
      .from(sessions)
      .where(eq(sessions.serverId, server.id));
    expect(play?.itemId).toBe(copy.Id);
  });

  test("plays of an episode move to the same episode with another year", async () => {
    const episode = (values: Partial<JellyfinBaseItemDto>) => ({
      ...film,
      Type: "Episode",
      ProviderIds: {},
      SeriesName: "Show",
      ProductionYear: 2020,
      ParentIndexNumber: 1,
      IndexNumber: 2,
      ...values,
    });
    jellyfin.set("movies", [episode({})]);
    jellyfin.set("shows", [
      episode({ Id: "wrong-episode", IndexNumber: 3 }),
      episode({ Id: "same-episode", ProductionYear: 2021 }),
    ]);
    await fullSync();
    await seedHistory();
    jellyfin.delete("movies");
    await fullSync();
    await cleanupDeletedItems(server);
    const [play] = await db
      .select({ itemId: sessions.itemId })
      .from(sessions)
      .where(eq(sessions.serverId, server.id));
    expect(play?.itemId).toBe("same-episode");
  });

  test("an item in two libraries lives on in the one that is left", async () => {
    jellyfin.set("shows", [other, film]);
    await fullSync();
    await seedHistory();
    expect(await filmLibraries()).toEqual(["movies", "shows"]);
    jellyfin.delete("movies");
    // Between the two steps of a full sync the item is still live
    await syncLibraries(server);
    await cleanupDeletedItems(server);
    expect((await filmState()).deleted).toBe(false);
    await fullSync();
    await cleanupDeletedItems(server);

    expect(await filmState()).toEqual({
      libraryId: "shows",
      deleted: false,
      ...history,
    });
    expect(await filmLibraries()).toEqual(["shows"]);
    expect(await storedLibraries()).toEqual(["shows"]);
  });

  test("a library missing from the list for a moment loses nothing", async () => {
    await fullSync();
    await seedHistory();
    const intact = { libraryId: "movies", deleted: false, ...history };

    // Only the cleanup sees the short list
    unlisted.add("movies");
    await cleanupDeletedItems(server);
    unlisted.clear();
    expect(await filmState()).toEqual(intact);

    // Only the library sync sees it
    unlisted.add("movies");
    await syncLibraries(server);
    unlisted.clear();
    expect(await cleanupDeletedItems(server)).toMatchObject({
      status: "success",
      metrics: { itemsSoftDeleted: 0 },
    });
    expect(await filmState()).toEqual(intact);
    await syncRecentlyAddedItems(server);
    expect(await currentLibraries()).toEqual(["movies", "shows"]);

    // A whole full sync sees it
    unlisted.add("movies");
    await fullSync();
    unlisted.clear();
    await fullSync();
    expect(await filmState()).toEqual(intact);
    expect(await currentLibraries()).toEqual(["movies", "shows"]);
  });

  test("an empty library list changes nothing", async () => {
    await fullSync();
    await seedHistory();
    jellyfin.delete("movies");
    await syncLibraries(server);
    unlisted.add("shows");
    await syncLibraries(server);
    await cleanupDeletedItems(server);
    expect((await filmState()).deleted).toBe(false);
    expect(await storedLibraries()).toEqual(["movies", "shows"]);
  });

  test("a library without items is current until it's removed", async () => {
    jellyfin.set("empty", []);
    await fullSync();
    expect(await currentLibraries()).toEqual(["empty", "movies", "shows"]);
    jellyfin.delete("empty");
    await fullSync();
    expect(await storedLibraries()).toEqual(["movies", "shows"]);
  });

  test("syncing the renamed library alone moves its items too", async () => {
    await fullSync();
    await seedHistory();
    rename();
    await syncLibraries(server);
    await syncItems(server, { libraryId: "films", apiRequestDelayMs: 0 });
    expect(await filmState()).toMatchObject({ libraryId: "films", ...history });
    expect(await storedLibraries()).toEqual(["films", "shows"]);
  });

  test("another server with the same ids is left alone", async () => {
    const second = await createServer();
    await fullSync();
    await seedHistory();
    await fullSync(second.server);
    await seedHistory(second.server, second.userId);

    jellyfin.delete("movies");
    await fullSync();
    await cleanupDeletedItems(server);

    expect(await filmState()).toMatchObject({ deleted: true, plays: 1 });
    expect(await filmState(second.server)).toEqual({
      libraryId: "movies",
      deleted: false,
      ...history,
    });
    expect(await currentLibraries()).toEqual(["shows"]);
    expect(await currentLibraries(second.server)).toEqual(["movies", "shows"]);
  });
});
