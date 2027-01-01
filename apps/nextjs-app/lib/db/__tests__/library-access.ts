import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  type ItemLimitsPolicy,
  itemLibraries,
  itemPeople,
  items,
  libraries,
  people,
  type Server,
  servers,
  sessions,
  userItemLimits,
  users,
  userVisibleItems,
  watchlistItems,
  watchlists,
} from "@streamystats/database";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { NextRequest } from "next/server";
import type { SessionUser } from "@/lib/session";

let session: SessionUser | null = null;
mock.module("server-only", () => ({}));
mock.module("next/cache", () => ({
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
mock.module("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {} }),
  headers: async () => new Headers(),
}));
mock.module("@/lib/session", () => ({
  getSession: async () => session,
  createSession: async (user: SessionUser) => {
    session = user;
  },
}));

const { createChatTools } = await import("@/lib/ai/tools");
const { login } = await import("@/lib/auth");
const { getActorDetails } = await import("../actors");
const { getStatisticsExclusions } = await import("../exclusions");
const { getHistoryByFilters, getUserHistory } = await import("../history");
const { getAlmostDoneSeries, getItemDetails, getSeasonsAndEpisodes } =
  await import("../items");
const { getMostWatchedItems } = await import("../statistics");
const peopleStats = await import("../people-stats");
const { globalSearch } = await import("../search");
const { getSimilarSeries, getSimilarSeriesForItem } = await import(
  "../similar-series-statistics"
);
const { getSimilarItemsForItem, getSimilarStatistics } = await import(
  "../similar-statistics"
);
const { getUserTasteProfile } = await import("../taste-profile");
const { getSimilarUsers } = await import("../user-similarity");
const {
  addUserOnSignIn,
  getTotalWatchTimeForUsers,
  getUserGenreStats,
  getViewerUserId,
} = await import("../users");
const { getWatchlistsForUser } = await import("../watchlists");
const { getWrappedData } = await import("../wrapped");
const { GET: getRecommendations, POST: postRecommendations } = await import(
  "@/app/api/recommendations/route"
);
const { GET: getWatchlist } = await import("@/app/api/watchlists/[id]/route");
const { GET: getWatchlistItems } = await import(
  "@/app/api/watchlists/[id]/items/route"
);
const { GET: getPromoted } = await import(
  "@/app/api/watchlists/promoted/route"
);

const { default: ActorPage } = await import(
  "@/app/(app)/servers/[id]/(auth)/actors/[actorId]/page"
);
const { PeopleStats } = await import(
  "@/app/(app)/servers/[id]/(auth)/dashboard/people/PeopleStats"
);
const { UserLeaderboard } = await import(
  "@/app/(app)/servers/[id]/(auth)/dashboard/UserLeaderboard"
);
const { default: ItemPage } = await import(
  "@/app/(app)/servers/[id]/(auth)/library/[itemId]/page"
);
const { default: FingerprintPage } = await import(
  "@/app/(app)/servers/[id]/(auth)/users/[userId]/fingerprint/page"
);
const { default: UserPage } = await import(
  "@/app/(app)/servers/[id]/(auth)/users/[userId]/page"
);
const { default: WatchlistPage } = await import(
  "@/app/(app)/servers/[id]/(auth)/watchlists/[watchlistId]/page"
);
const { WrappedContent } = await import("@/components/wrapped/WrappedContent");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;
const originalFetch = globalThis.fetch;

describe.skipIf(!testUrl)("titles from libraries a user can't open", () => {
  const suffix = crypto.randomUUID();
  const id = (name: string) => `${name}-${suffix}`;
  const kidsLibrary = id("library-kids");
  const adultLibrary = id("library-adult");
  // Left out of statistics for everyone
  const homeLibrary = id("library-home");

  const restricted = id("restricted");
  // Every library, but Jellyfin hides the Adult titles from them by age rating
  const limited = id("limited");
  // The same, before their titles have been listed
  const unlisted = id("unlisted");
  const everything = id("everything");
  const admin = id("admin");
  const excluded = id("excluded");
  const unsynced = id("unsynced");

  // "Shared" is stored under Adult and also in Kids
  const groups = [
    { name: "Kids", libraryId: kidsLibrary },
    { name: "Shared", libraryId: adultLibrary },
    { name: "Adult", libraryId: adultLibrary },
    { name: "Home", libraryId: homeLibrary },
  ];
  type Group = "Kids" | "Shared" | "Adult" | "Home";
  let server: Server;
  let publicList: number;

  const as = (userId: string, isAdmin = false): SessionUser => ({
    id: userId,
    name: userId,
    serverId: server.id,
    isAdmin,
  });

  /** Which groups have a title, person or library anywhere in a result */
  function groupsIn(result: unknown): Group[] {
    const text = JSON.stringify(result, (key, value) => {
      // A rendered page is a React element: keep its props, not its internals
      if (key.startsWith("_") || (key === "type" && typeof value === "object"))
        return undefined;
      return typeof value === "bigint" ? String(value) : value;
    });
    return (["Kids", "Shared", "Adult", "Home"] as const).filter((group) =>
      new RegExp(`${group} (film|seed|series|show|episode|star|library)`).test(
        text ?? "",
      ),
    );
  }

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
    const [created] = await db
      .insert(servers)
      .values({
        name: `Access ${suffix}`,
        url: `http://access.invalid/${suffix}`,
        apiKey: "fixture",
        excludedLibraryIds: [homeLibrary],
        excludedUserIds: [excluded],
      })
      .returning();
    if (!created) throw new Error("Missing server");
    server = created;
    const serverId = server.id;

    await db.insert(libraries).values([
      { serverId, id: kidsLibrary, name: "Kids library", type: "movies" },
      { serverId, id: adultLibrary, name: "Adult library", type: "movies" },
      { serverId, id: homeLibrary, name: "Home library", type: "movies" },
    ]);
    await db.insert(users).values([
      {
        serverId,
        id: restricted,
        name: "Restricted",
        enableAllFolders: false,
        enabledFolders: [kidsLibrary],
      },
      { serverId, id: limited, name: "Limited" },
      { serverId, id: unlisted, name: "Unlisted" },
      { serverId, id: everything, name: "Everything" },
      { serverId, id: admin, name: "Admin", isAdministrator: true },
      { serverId, id: excluded, name: "Excluded" },
    ]);

    await db.insert(userItemLimits).values(
      [limited, unlisted].map((userId) => ({
        serverId,
        userId,
        limits: {
          maxParentalRating: 10,
          maxParentalSubRating: null,
          blockUnratedItems: [],
          blockedTags: [],
          allowedTags: [],
          blockedMediaFolders: [],
        },
      })),
    );

    for (const [index, { name, libraryId }] of groups.entries()) {
      const base = {
        serverId,
        libraryId,
        isFolder: false,
        rawData: {},
        genres: [`${name} genre`, "Drama"],
        communityRating: 8,
        dateCreated: new Date("2026-01-01T12:00:00Z"),
        embedding: [1, index / 100, 0],
      };
      const star = id(`star-${name}`);
      await db
        .insert(people)
        .values({ serverId, id: star, name: `${name} star` });
      const fixtures = [
        {
          ...base,
          id: id(`film-${name}`),
          name: `${name} film`,
          type: "Movie",
        },
        {
          ...base,
          id: id(`seed-${name}`),
          name: `${name} seed`,
          type: "Movie",
        },
        {
          ...base,
          id: id(`series-${name}`),
          name: `${name} series`,
          type: "Series",
        },
        {
          ...base,
          id: id(`show-${name}`),
          name: `${name} show`,
          type: "Series",
        },
        ...[1, 2].map((number) => ({
          ...base,
          id: id(`episode-${name}-${number}`),
          name: `${name} episode ${number}`,
          type: "Episode",
          embedding: null,
          seriesId: id(`show-${name}`),
          seriesName: `${name} show`,
          parentIndexNumber: 1,
          indexNumber: number,
        })),
      ];
      await db.insert(items).values(fixtures);
      if (name !== "Adult") {
        await db.insert(userVisibleItems).values(
          fixtures.map((item) => ({
            serverId,
            userId: limited,
            itemId: item.id,
          })),
        );
      }
      if (name === "Shared") {
        await db.insert(itemLibraries).values(
          fixtures.flatMap((item) =>
            [adultLibrary, kidsLibrary].map((library) => ({
              serverId,
              itemId: item.id,
              libraryId: library,
            })),
          ),
        );
      }
      for (const item of fixtures) {
        if (item.type === "Episode") continue;
        await db.insert(itemPeople).values(
          (["Actor", "Director"] as const).map((type) => ({
            serverId,
            itemId: item.id,
            personId: star,
            type,
            role: "Hero",
          })),
        );
      }

      // Everyone has seen the seed and both episodes of the show, twice
      const played = fixtures.filter(
        (item) => item.type === "Episode" || item.name.endsWith("seed"),
      );
      await db.insert(sessions).values(
        [restricted, limited, unlisted, everything, admin, excluded].flatMap(
          (userId) =>
            played.flatMap((item) =>
              [1, 2].map((play) => ({
                id: `play-${play}-${userId}-${item.id}`,
                serverId,
                userId,
                userName: userId,
                itemId: item.id,
                itemName: item.name,
                seriesId: "seriesId" in item ? item.seriesId : null,
                playDuration: 600,
                startTime: new Date(`2026-01-0${play}T12:00:00Z`),
                endTime: new Date(`2026-01-0${play}T13:00:00Z`),
                percentComplete: 100,
                completed: true,
                isPaused: false,
                isMuted: false,
                isActive: false,
                rawData: {},
              })),
            ),
        ),
      );
    }

    const [list] = await db
      .insert(watchlists)
      .values({
        serverId,
        userId: admin,
        name: "Family",
        isPublic: true,
        isPromoted: true,
      })
      .returning();
    if (!list) throw new Error("Missing watchlist");
    publicList = list.id;
    await db.insert(watchlistItems).values(
      groups.map(({ name }, position) => ({
        watchlistId: list.id,
        serverId,
        itemId: id(`film-${name}`),
        position,
      })),
    );
  }, 30_000);

  // Jellyfin, for the routes that take a token. The token is the user's id.
  beforeEach(() => {
    session = null;
    const jellyfin = async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const { pathname } = new URL(String(input));
      const token = /Token="([^"]*)"/.exec(
        new Headers(init?.headers).get("authorization") ?? "",
      )?.[1];
      const jellyfinUser = (userId: string) => ({
        Id: userId,
        Name: userId,
        Policy: {
          IsAdministrator: userId === admin,
          EnableAllFolders: false,
          EnabledFolders: [kidsLibrary],
        },
      });
      if (pathname.endsWith("/Users/AuthenticateByName")) {
        const { Username } = JSON.parse(String(init?.body));
        return Response.json({
          AccessToken: Username,
          User: jellyfinUser(Username),
        });
      }
      if (pathname.endsWith("/Auth/Keys") && token === "api-key")
        return Response.json({ Items: [{ AccessToken: token }] });
      if (pathname.endsWith("/Users/Me") && token && token !== "api-key")
        return Response.json(jellyfinUser(token));
      return new Response(null, { status: 401 });
    };
    globalThis.fetch = Object.assign(jellyfin, {
      preconnect: originalFetch.preconnect,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterAll(async () => {
    if (server) await db.delete(servers).where(eq(servers.id, server.id));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  /** Every list that takes the viewer, by who watches: [name, list] */
  const lists: [string, (viewer?: string) => Promise<unknown>][] = [
    [
      "similar movies",
      (viewer) =>
        getSimilarItemsForItem(server.id, id("seed-Kids"), 20, viewer),
    ],
    [
      "similar series",
      (viewer) =>
        getSimilarSeriesForItem(server.id, id("show-Kids"), 20, viewer),
    ],
    [
      "movie recommendations, with what they are based on",
      (viewer) =>
        getSimilarStatistics({
          serverId: server.id,
          userId: restricted,
          viewerUserId: viewer,
        }),
    ],
    [
      "series recommendations, with what they are based on",
      (viewer) =>
        getSimilarSeries({
          serverId: server.id,
          userId: restricted,
          viewerUserId: viewer,
        }),
    ],
    [
      "people by titles",
      (viewer) =>
        peopleStats.getTopPeopleByLibraryPresence(
          server.id,
          "Actor",
          "all",
          20,
          viewer,
        ),
    ],
    [
      "people by watch time",
      (viewer) =>
        peopleStats.getTopPeopleByWatchTime(
          server.id,
          "Actor",
          "all",
          20,
          viewer,
        ),
    ],
    [
      "people by plays",
      (viewer) =>
        peopleStats.getTopPeopleByPlayCount(
          server.id,
          "Director",
          "all",
          20,
          "playCount",
          viewer,
        ),
    ],
    [
      "director and actor pairs",
      (viewer) =>
        peopleStats.getTopDirectorActorCombinations(
          server.id,
          "all",
          15,
          viewer,
        ),
    ],
    [
      "people search",
      async (viewer) =>
        (await globalSearch(server.id, "star", restricted, {}, viewer)).actors,
    ],
    [
      "play search",
      async (viewer) =>
        (
          await globalSearch(
            server.id,
            "seed",
            restricted,
            { sessionLimit: 100 },
            viewer,
          )
        ).sessions,
    ],
    [
      "a user's plays",
      (viewer) =>
        getUserHistory(server.id, restricted, { viewerUserId: viewer }),
    ],
    [
      "taste profile",
      (viewer) =>
        getUserTasteProfile(server.id, restricted, "Restricted", viewer),
    ],
    [
      "titles shared with similar users",
      (viewer) => getSimilarUsers(server.id, restricted, viewer),
    ],
    [
      "wrapped",
      (viewer) =>
        getWrappedData({
          serverId: server.id,
          userId: restricted,
          year: 2026,
          viewerUserId: viewer,
        }),
    ],
  ];

  test.each(lists)("%s follow the viewer's access", async (_name, list) => {
    expect(groupsIn(await list(restricted))).toEqual(["Kids", "Shared"]);
    expect(groupsIn(await list(limited))).toEqual(["Kids", "Shared"]);
    expect(groupsIn(await list(unlisted))).toEqual([]);
    expect(groupsIn(await list(unsynced))).toEqual([]);
    // Admins and API keys have no viewer; only server exclusions apply
    const forAdmins = ["Kids", "Shared", "Adult"];
    expect(groupsIn(await list(undefined))).toEqual(forAdmins);
    expect(groupsIn(await list(admin))).toEqual(forAdmins);
    expect(groupsIn(await list(everything))).toEqual(forAdmins);
  });

  test("the pages take the viewer from the session", async () => {
    const params = <T extends object>(rest: T) =>
      Promise.resolve({ id: String(server.id), ...rest });
    const render = async (userId: string) => ({
      actor: await ActorPage({
        params: params({ actorId: id("star-Shared") }),
      }),
      people: await PeopleStats({
        server,
        mediaType: "all",
        playCountSort: "playCount",
      }),
      item: await ItemPage({
        params: Promise.resolve({ id: server.id, itemId: id("seed-Kids") }),
      }),
      series: await ItemPage({
        params: Promise.resolve({ id: server.id, itemId: id("show-Kids") }),
      }),
      fingerprint: await FingerprintPage({ params: params({ userId }) }),
      user: await UserPage({
        params: params({ userId }),
        searchParams: Promise.resolve({}),
      }),
      watchlist: await WatchlistPage({
        params: params({ watchlistId: String(publicList) }),
        searchParams: Promise.resolve({}),
      }),
      wrapped: await WrappedContent({
        serverId: server.id,
        userId,
        userName: userId,
        year: 2026,
        availableYears: [2026],
        server,
      }),
    });

    session = as(restricted);
    for (const [page, content] of Object.entries(await render(restricted))) {
      const expected = page === "actor" ? ["Shared"] : ["Kids", "Shared"];
      expect({ page, groups: groupsIn(content) }).toEqual({
        page,
        groups: expected as Group[],
      });
    }
    session = as(admin, true);
    for (const [page, content] of Object.entries(await render(admin))) {
      if (page === "actor") continue;
      expect({ page, groups: groupsIn(content) }).toEqual({
        page,
        groups:
          page === "watchlist"
            ? ["Kids", "Shared", "Adult", "Home"]
            : ["Kids", "Shared", "Adult"],
      });
    }
    const leaderboard = await UserLeaderboard({ server });
    expect(leaderboard.props.totalWatchTime[excluded]).toBe(0);
    expect(leaderboard.props.totalWatchTime[admin]).toBe(3 * 3 * 2 * 600);
  });

  test("a title's own page and watchlists follow a user's item limits", async () => {
    const opens = async (name: Group, viewerUserId: string) =>
      (await getItemDetails({
        serverId: server.id,
        itemId: id(`film-${name}`),
        viewerUserId,
      })) !== null;
    expect(await opens("Kids", limited)).toBe(true);
    expect(await opens("Adult", limited)).toBe(false);
    expect(await opens("Kids", unlisted)).toBe(false);
    expect(await opens("Adult", everything)).toBe(true);

    const watchlist = async (userId: string) => {
      session = as(userId);
      return groupsIn(
        await WatchlistPage({
          params: Promise.resolve({
            id: String(server.id),
            watchlistId: String(publicList),
          }),
          searchParams: Promise.resolve({}),
        }),
      );
    };
    expect(await watchlist(limited)).toEqual(["Kids", "Shared"]);
    expect(await watchlist(unlisted)).toEqual([]);
  });

  describe("when a series and its episodes have ratings of their own", () => {
    const visibleItem = (itemId: string) => ({
      serverId: server.id,
      userId: limited,
      itemId,
    });
    const hide = (itemId: string) =>
      db
        .delete(userVisibleItems)
        .where(
          and(
            eq(userVisibleItems.userId, limited),
            eq(userVisibleItems.itemId, itemId),
          ),
        );

    test("a series' page leaves out its hidden episodes", async () => {
      const page = async (viewerUserId?: string) => {
        const title = { serverId: server.id, viewerUserId };
        const seriesId = id("show-Kids");
        const details = await getItemDetails({
          ...title,
          itemId: seriesId,
          userId: limited,
        });
        return {
          listed: (await getSeasonsAndEpisodes({ ...title, seriesId })).flatMap(
            (season) => season.episodes.map(({ name }) => name),
          ),
          played: [
            ...new Set(
              details?.watchHistory.map(({ session }) => session.itemName),
            ),
          ].sort(),
          total: details?.episodeStats?.totalEpisodes,
          views: details?.totalViews,
        };
      };
      const both = ["Kids episode 1", "Kids episode 2"];
      await hide(id("episode-Kids-2"));
      try {
        expect(await page(limited)).toEqual({
          listed: ["Kids episode 1"],
          played: ["Kids episode 1"],
          total: 1,
          views: 2,
        });
        expect(await page()).toEqual({
          listed: both,
          played: both,
          total: 2,
          views: 4,
        });
      } finally {
        await db
          .insert(userVisibleItems)
          .values(visibleItem(id("episode-Kids-2")));
      }
    });

    test("a hidden series isn't named through an episode they can see", async () => {
      const year = { serverId: server.id, userId: limited, year: 2026 };
      const named = async (viewerUserId?: string) =>
        JSON.stringify([
          (await getMostWatchedItems({ ...year, viewerUserId })).Series,
          (await getWrappedData({ ...year, viewerUserId })).topItems.series,
          await getAlmostDoneSeries({
            ...year,
            minPercent: 0,
            maxPercent: 100,
            viewerUserId,
          }),
        ]).includes("Kids show");
      await hide(id("show-Kids"));
      try {
        expect(await named(limited)).toBe(false);
        expect(await named()).toBe(true);
      } finally {
        await db.insert(userVisibleItems).values(visibleItem(id("show-Kids")));
      }
    });
  });

  test("someone new has their item limits from the moment they sign in", async () => {
    const signIn = async (name: string, policy: ItemLimitsPolicy) => {
      await addUserOnSignIn({
        serverId: server.id,
        user: {
          Id: id(name),
          Name: name,
          Policy: { IsAdministrator: false, EnableAllFolders: true, ...policy },
        },
      });
      const { items: found } = await globalSearch(
        server.id,
        "film",
        id(name),
        {},
        id(name),
      );
      return groupsIn(found);
    };
    expect(await signIn("new-kid", { MaxParentalRating: 7 })).toEqual([]);
    expect(await signIn("new-adult", {})).toEqual(["Kids", "Shared", "Adult"]);
  });

  test("a person's page lists only titles the viewer can open", async () => {
    const page = async (name: Group, viewerUserId?: string) => {
      const person = await getActorDetails({
        serverId: server.id,
        actorId: id(`star-${name}`),
        viewerUserId,
      });
      return person && new Set(person.items.map(({ item }) => item.name)).size;
    };
    expect(await page("Shared", restricted)).toBe(4);
    expect(await page("Adult", restricted)).toBeNull();
    expect(await page("Kids", unsynced)).toBeNull();
    expect(await page("Adult")).toBe(4);
    expect(await page("Home")).toBeNull();
  });

  test("genres on a user's page follow the same libraries", async () => {
    const genres = async (viewerUserId?: string) =>
      (
        await getUserGenreStats({
          serverId: server.id,
          userId: restricted,
          viewerUserId,
        })
      )
        .map((stat) => stat.genre)
        .sort();
    expect(await genres(restricted)).toEqual([
      "Drama",
      "Kids genre",
      "Shared genre",
    ]);
    expect(await genres()).toEqual([
      "Adult genre",
      "Drama",
      "Kids genre",
      "Shared genre",
    ]);
  });

  test("the leaderboard leaves out excluded users, libraries and other servers", async () => {
    const totals = await getTotalWatchTimeForUsers({
      serverId: server.id,
      userIds: [restricted, excluded],
    });
    // Kids, Shared and Adult: a movie and two episodes, twice, 600 s each
    expect(totals).toEqual({ [restricted]: 3 * 3 * 2 * 600, [excluded]: 0 });
    expect(
      await getTotalWatchTimeForUsers({
        serverId: server.id + 1_000_000,
        userIds: [restricted],
      }),
    ).toEqual({ [restricted]: 0 });
  });

  describe("chat tools", () => {
    const options = { toolCallId: "call", messages: [], context: {} };

    async function answers(userId: string, isAdmin: boolean) {
      const tools = createChatTools(server.id, userId, isAdmin);
      const all = { limit: 50, type: "all" as const };
      return {
        mostWatchedMovies: await tools.getUserMostWatchedMovies.execute?.(
          { limit: 50 },
          options,
        ),
        mostWatchedSeries: await tools.getUserMostWatchedSeries.execute?.(
          { limit: 50 },
          options,
        ),
        recommendations: await tools.getPersonalizedRecommendations.execute?.(
          all,
          options,
        ),
        recentlyAdded: await tools.getRecentlyAddedItems.execute?.(
          all,
          options,
        ),
        search: await tools.searchItems.execute?.(
          { ...all, query: "s" },
          options,
        ),
        person: await tools.findItemsByPerson.execute?.(
          { ...all, personNames: ["star"], creditType: "Actor" },
          options,
        ),
        character: await tools.findItemsByCharacter.execute?.(
          { ...all, characterName: "Hero" },
          options,
        ),
        history: await tools.getHistoryByFilters.execute?.(
          { itemType: "all", limit: 100, userId },
          options,
        ),
        libraries: await tools.getLibraries.execute?.({}, options),
        similar: await tools.getSimilarToItem.execute?.(
          { itemName: "Shared seed", limit: 50 },
          options,
        ),
        genre: await tools.getItemsByGenre.execute?.(
          { ...all, genre: "Drama" },
          options,
        ),
        topRated: await tools.getTopRatedItems.execute?.(
          { ...all, minRating: 7 },
          options,
        ),
        textSearch: await tools.searchLibraryBySemanticQuery.execute?.(
          { ...all, query: "s" },
          options,
        ),
      };
    }

    test("name only titles the user can open", async () => {
      for (const [tool, answer] of Object.entries(
        await answers(restricted, false),
      )) {
        // The library list has no "Shared" library to show
        const expected = tool === "libraries" ? ["Kids"] : ["Kids", "Shared"];
        expect({ tool, groups: groupsIn(answer) }).toEqual({
          tool,
          groups: expected as Group[],
        });
      }
    });

    test("leave out titles hidden by a user's item limits", async () => {
      const { libraries: _libraries, ...rest } = await answers(limited, false);
      expect(groupsIn(rest)).toEqual(["Kids", "Shared"]);
    });

    test("name nothing to a user who isn't synced", async () => {
      const { similar, ...rest } = await answers(unsynced, false);
      expect(groupsIn(rest)).toEqual([]);
      expect(similar).toEqual({
        similar: [],
        message: 'Could not find "Shared seed" in the library',
      });
    });

    test("name everything but excluded libraries to an admin", async () => {
      for (const [tool, answer] of Object.entries(await answers(admin, true))) {
        const expected =
          tool === "libraries"
            ? ["Kids", "Adult"]
            : ["Kids", "Shared", "Adult"];
        expect({ tool, groups: groupsIn(answer) }).toEqual({
          tool,
          groups: expected as Group[],
        });
      }
    });

    test("don't start from a title the user can't open", async () => {
      const tools = createChatTools(server.id, restricted, false);
      expect(
        await tools.getSimilarToItem.execute?.(
          { itemName: "Adult seed", limit: 50 },
          options,
        ),
      ).toEqual({
        similar: [],
        message: 'Could not find "Adult seed" in the library',
      });
    });

    test("don't recommend a hidden title to watch with someone", async () => {
      const shared = async (userId: string, isAdmin: boolean) =>
        groupsIn(
          await createChatTools(
            server.id,
            userId,
            isAdmin,
          ).getSharedRecommendations.execute?.(
            { otherUserName: "Everything", limit: 50 },
            options,
          ),
        );
      expect(await shared(restricted, false)).toEqual(["Kids", "Shared"]);
      expect(await shared(admin, true)).toEqual(["Kids", "Shared", "Adult"]);
    });

    test("recommend series as well as movies", async () => {
      const tools = createChatTools(server.id, restricted, false);
      const types = async (type: "Movie" | "Series" | "all", limit: number) => {
        const answer = await tools.getPersonalizedRecommendations.execute?.(
          { type, limit },
          options,
        );
        return answer && "recommendations" in answer
          ? answer.recommendations.map((r) => r.type)
          : undefined;
      };
      expect(await types("Series", 1)).toEqual(["Series"]);
      expect(await types("Movie", 1)).toEqual(["Movie"]);
      expect(await types("all", 2)).toEqual(["Movie", "Series"]);

      const shared = await tools.getSharedRecommendations.execute?.(
        { otherUserName: "Everything", limit: 2 },
        options,
      );
      expect(shared).toMatchObject({
        recommendations: [
          { type: "Movie", similarity: expect.any(Number) },
          { type: "Series", similarity: expect.any(Number) },
        ],
      });
    });

    test("leave hidden titles out of a semantic search", async () => {
      await db
        .update(servers)
        .set({
          embeddingProvider: "ollama",
          embeddingBaseUrl: "http://ollama.invalid",
          embeddingModel: "fixture",
        })
        .where(eq(servers.id, server.id));
      globalThis.fetch = Object.assign(
        async () => Response.json({ embeddings: [[1, 0, 0]] }),
        { preconnect: originalFetch.preconnect },
      );
      const search = (userId: string, isAdmin: boolean) =>
        createChatTools(
          server.id,
          userId,
          isAdmin,
        ).searchLibraryBySemanticQuery.execute?.(
          { query: "anything", type: "all", limit: 50 },
          options,
        );
      try {
        const answer = await search(restricted, false);
        expect(answer).toMatchObject({ usedEmbeddings: true });
        expect(groupsIn(answer)).toEqual(["Kids", "Shared"]);
        expect(groupsIn(await search(admin, true))).toEqual([
          "Kids",
          "Shared",
          "Adult",
        ]);
      } finally {
        await db
          .update(servers)
          .set({ embeddingProvider: null })
          .where(eq(servers.id, server.id));
      }
    });
  });

  describe("API clients", () => {
    const request = (path: string, token: string) =>
      new NextRequest(`http://streamystats.invalid${path}`, {
        headers: { authorization: `MediaBrowser Token="${token}"` },
      });

    async function recommendations(token: string, query = "") {
      const response = await getRecommendations(
        request(`/api/recommendations?serverId=${server.id}${query}`, token),
      );
      expect(response.status).toBe(200);
      return await response.json();
    }

    test("/api/recommendations uses the token's user", async () => {
      const body = await recommendations(restricted);
      expect(groupsIn(body.data)).toEqual(["Kids", "Shared"]);
      expect(Object.keys(body).sort()).toEqual([
        "data",
        "params",
        "server",
        "user",
      ]);
      expect(Object.keys(body.data[0]).sort()).toEqual([
        "basedOn",
        "item",
        "reason",
        "similarity",
      ]);

      const ids = await recommendations(restricted, "&format=ids");
      expect(ids.data.movies.sort()).toEqual([
        id("film-Kids"),
        id("film-Shared"),
      ]);
      expect(ids.data.series.sort()).toEqual([
        id("series-Kids"),
        id("series-Shared"),
      ]);

      expect((await recommendations(unsynced)).data).toEqual([]);
      expect(groupsIn((await recommendations(admin)).data)).toEqual([
        "Kids",
        "Shared",
        "Adult",
      ]);
    });

    test("an API key can still ask for any user, a user only for themselves", async () => {
      const target = `&targetUserId=${everything}`;
      const byKey = await recommendations("api-key", target);
      expect(byKey.user.id).toBe(everything);
      expect(groupsIn(byKey.data)).toEqual(["Kids", "Shared", "Adult"]);

      const byUser = await recommendations(restricted, target);
      expect(byUser.user.id).toBe(restricted);
      expect(groupsIn(byUser.data)).toEqual(["Kids", "Shared"]);
    });

    test("/api/recommendations with a password follows the same libraries", async () => {
      const post = async (username: string) => {
        const response = await postRecommendations(
          new NextRequest(
            `http://streamystats.invalid/api/recommendations?serverId=${server.id}`,
            {
              method: "POST",
              body: JSON.stringify({ username, password: "fixture" }),
            },
          ),
        );
        return groupsIn((await response.json()).data);
      };
      expect(await post(restricted)).toEqual(["Kids", "Shared"]);
      expect(await post(admin)).toEqual(["Kids", "Shared", "Adult"]);
    });

    test("a public watchlist shows only titles the reader can open", async () => {
      const params = Promise.resolve({ id: String(publicList) });
      const path = `/api/watchlists/${publicList}`;
      const read = async (token: string) => {
        const [list, listItems, promoted] = await Promise.all([
          getWatchlist(request(path, token), { params }),
          getWatchlistItems(request(`${path}/items`, token), { params }),
          getPromoted(
            request(`/api/watchlists/promoted?serverId=${server.id}`, token),
          ),
        ]);
        const promotedBody = await promoted.json();
        return {
          list: groupsIn(await list.json()),
          items: groupsIn(await listItems.json()),
          preview: groupsIn(promotedBody),
          count: promotedBody.data[0].itemCount,
        };
      };
      const own: Group[] = ["Kids", "Shared"];
      expect(await read(restricted)).toEqual({
        list: own,
        items: own,
        preview: own,
        count: 2,
      });
      expect(await read(unsynced)).toEqual({
        list: [],
        items: [],
        preview: [],
        count: 0,
      });
      // Someone put these on the list by hand, so exclusions don't apply
      const all: Group[] = ["Kids", "Shared", "Adult", "Home"];
      for (const token of [admin, "api-key", everything]) {
        expect(await read(token)).toEqual({
          list: all,
          items: all,
          preview: all,
          count: 4,
        });
      }
      const [listed] = await getWatchlistsForUser({
        serverId: server.id,
        userId: restricted,
        viewerUserId: restricted,
      });
      expect(listed?.itemCount).toBe(2);
    });
  });

  describe("who the viewer is", () => {
    test("only admins are unrestricted", async () => {
      session = as(admin, true);
      expect(await getViewerUserId()).toBeUndefined();
      // Also one the user sync hasn't seen
      session = as(unsynced, true);
      expect(await getViewerUserId()).toBeUndefined();
      session = as(restricted);
      expect(await getViewerUserId()).toBe(restricted);

      session = null;
      const { allowedLibraryIds } = await getStatisticsExclusions(
        server.id,
        await getViewerUserId(),
      );
      expect(allowedLibraryIds).toEqual([]);
    });

    test("an unsynced user opens no item and has no plays", async () => {
      expect(
        await getItemDetails({
          serverId: server.id,
          itemId: id("film-Kids"),
          viewerUserId: unsynced,
        }),
      ).toBeNull();
      expect(
        await getHistoryByFilters({
          serverId: server.id,
          viewerUserId: unsynced,
        }),
      ).toEqual([]);
    });

    test("signing in stores a new user's libraries, and leaves a known user alone", async () => {
      const newcomer = id("newcomer");
      const allowed = async (userId: string) =>
        (await getStatisticsExclusions(server.id, userId)).allowedLibraryIds;
      expect(await allowed(newcomer)).toEqual([]);
      await login({ serverId: server.id, username: newcomer });
      expect(await allowed(newcomer)).toEqual([kidsLibrary]);

      // Jellyfin's answer above names one library; the sync knows better
      await login({ serverId: server.id, username: everything });
      expect(await allowed(everything)).toBeNull();
    });
  });
});
