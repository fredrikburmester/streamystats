import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  itemPeople,
  items,
  libraries,
  people,
  servers,
  sessions,
  users,
} from "@streamystats/database";
import { and, eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { NextRequest } from "next/server";

mock.module("server-only", () => ({}));
const signedIn = { id: "", name: "Viewer", serverId: 0, isAdmin: true };
mock.module("@/lib/session", () => ({ getSession: async () => signedIn }));
const { globalSearch } = await import("../search");
const { GET: searchRoute } = await import("@/app/api/search/route");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

type Fixture = Partial<typeof items.$inferInsert> & { name: string };

describe.skipIf(!testUrl)("global search", () => {
  const suffix = crypto.randomUUID();
  const viewerId = `viewer-${suffix}`;
  const filmsId = `films-${suffix}`;
  const hiddenId = `hidden-${suffix}`;
  const serverIds: number[] = [];
  let serverId = 0;
  let count = 0;

  const houseMusic = "House music. A house producer of house, deep house. ";
  const titles: Fixture[] = [
    { name: "House", type: "Series", communityRating: 8.7 },
    { name: "House of the Dragon", type: "Series", communityRating: 8.3 },
    { name: "House Party", type: "Audio", communityRating: 10 },
    { name: "The Little House", type: "Movie" },
    { name: "Greenhouse", type: "Movie", communityRating: 9.9 },
    { name: "Avicii", type: "MusicArtist", overview: houseMusic.repeat(5) },
    { name: "deadmau5", type: "MusicArtist", overview: houseMusic.repeat(5) },
    { name: "Breaking Bad", type: "Series" },
    { name: "Pilot", type: "Episode", seriesName: "Breaking Bad" },
    { name: "El Camino: A Breaking Bad Movie", type: "Movie" },
    { name: "Spirited Away", type: "Movie", originalTitle: "千と千尋の神隠し" },
    { name: "Сталкер", type: "Movie" },
    { name: "Amélie", type: "Movie" },
    { name: "X-Men", type: "Movie" },
    { name: "Tron.1982.1080p", type: "Movie", originalTitle: "Tron" },
    { name: "Ocean's Eleven", type: "Movie" },
    { name: "Fast & Furious", type: "Movie" },
    { name: "Her Story", type: "Series" },
    { name: "Pokémon", type: "Series", id: `pokemon-${suffix}` },
    {
      name: "I Choose You",
      type: "Episode",
      seriesId: `pokemon-${suffix}`,
      seriesName: "Pokémon",
    },
    { name: "Christmas Eve", type: "Movie" },
    { name: "Christopher", type: "Movie" },
    { name: "Da Capo", type: "Movie", communityRating: 9 },
    { name: "Då och nu", type: "Movie", communityRating: 2 },
    { name: "Hercules", type: "Series", communityRating: 10 },
    { name: "Mixtape", type: "Folder" },
    { name: "Mixtape", type: "Playlist" },
    { name: "Björn Ärlig", type: "Movie" },
    { name: "Harry Potter and the Philosopher's Stone", type: "Movie" },
    { name: "Spider-Man", type: "Movie" },
    { name: "Romance", type: "Movie", communityRating: 9 },
    { name: "100% Wolf", type: "Movie" },
    { name: "1000 Wolves", type: "Movie" },
    { name: "snake_case", type: "Movie" },
    { name: "snakescase", type: "Movie" },
    { name: "AC\\DC (Live)", type: "MusicAlbum" },
    { name: "Of Mice and Men", type: "Movie" },
    { name: "Out of Africa", type: "Movie" },
    { name: "Lofty", type: "Movie" },
    { name: "House of Secrets", type: "Movie", libraryId: hiddenId },
    { name: "Demolished House", type: "Movie", deletedAt: new Date() },
    // More exact episodes and extras than the limits below ask for
    ...Array.from({ length: 5 }, () => ({ name: "Winter", type: "Episode" })),
    { name: "The Winter", type: "Movie" },
    { name: "A Long Winter", type: "Series" },
  ];
  const cast = [
    ...Array.from({ length: 5 }, () => ["Bryan", "Actor"]),
    ["Bryan Cranston", "Actor"],
    ["Bryan Singer", "Director"],
    ["Obryan", "Writer"],
  ];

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
    for (const name of ["Search", "Other"]) {
      const [server] = await db
        .insert(servers)
        .values({
          name,
          url: `http://${name}.invalid/${suffix}`,
          apiKey: "fixture",
          excludedLibraryIds: [hiddenId],
        })
        .returning();
      if (!server) throw new Error("Missing server");
      serverIds.push(server.id);
      await db.insert(libraries).values(
        [filmsId, hiddenId].map((id) => ({
          serverId: server.id,
          id,
          name: "Films",
          type: "movies",
        })),
      );
    }
    const [first = 0, other = 0] = serverIds;
    serverId = first;
    signedIn.serverId = first;
    signedIn.id = viewerId;
    await db
      .insert(users)
      .values({ serverId, id: viewerId, name: "100% Viewer" });

    const toRow = (item: Fixture, onServer: number) => ({
      id: `item-${count++}-${suffix}`,
      type: "Movie",
      libraryId: filmsId,
      isFolder: false,
      rawData: {},
      ...item,
      serverId: onServer,
    });
    await db
      .insert(items)
      .values([
        ...titles.map((item) => toRow(item, serverId)),
        toRow({ name: "House of Another Server" }, other),
      ]);
    const [film] = await db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.serverId, serverId), eq(items.name, "House")))
      .limit(1);
    if (!film) throw new Error("Missing item");
    await db.insert(people).values(
      cast.map(([name = ""], index) => ({
        serverId,
        id: `person-${index}-${suffix}`,
        name,
      })),
    );
    await db.insert(itemPeople).values(
      cast.map(([, type = ""], index) => ({
        serverId,
        itemId: film.id,
        personId: `person-${index}-${suffix}`,
        type,
      })),
    );
    const idOf = async (name: string) => {
      const [item] = await db
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.serverId, serverId), eq(items.name, name)))
        .limit(1);
      if (!item) throw new Error(`Missing ${name}`);
      return item.id;
    };
    const credits: [string, string, [string, string][]][] = [
      [
        "zoe",
        "Zoë Nolan",
        [
          ["Lofty", "Director"],
          ["Lofty", "Actor"],
          ["Romance", "Director"],
        ],
      ],
      [
        "adam",
        "Adam Nolan",
        // More credits than Zoë, but all in one title
        ["Director", "Writer", "Producer", "Composer"].map((type) => [
          "Lofty",
          type,
        ]),
      ],
      ["north", "Nolan North", [["Pilot", "GuestStar"]]],
      ["band", "Nolan Band", [["House Party", "Artist"]]],
      [
        "trio",
        "Nolan Trio",
        [
          ["House Party", "Artist"],
          ["Avicii", "Artist"],
        ],
      ],
      ["gone", "Nolan Gone", [["Demolished House", "Actor"]]],
    ];
    for (const [id, name, roles] of credits) {
      const personId = `${id}-${suffix}`;
      await db.insert(people).values({ serverId, id: personId, name });
      for (const [title, type] of roles)
        await db
          .insert(itemPeople)
          .values({ serverId, itemId: await idOf(title), personId, type });
    }
    await db.insert(sessions).values(
      [film.id, null].map((itemId, index) => ({
        id: `session-${index}-${suffix}`,
        serverId,
        userId: viewerId,
        userName: "Viewer",
        itemId,
        itemName: "House",
        startTime: new Date(Date.UTC(2026, 0, 2 - index)),
        completed: true,
        isPaused: false,
        isMuted: false,
        isActive: false,
        rawData: {},
      })),
    );
  }, 30_000);

  afterAll(async () => {
    if (serverIds.length > 0)
      await db.delete(servers).where(inArray(servers.id, serverIds));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  async function find(query: string, itemLimit = 10) {
    const found = await globalSearch(serverId, query, viewerId, { itemLimit });
    return found.items.map((item) => item.title);
  }

  async function request(params: Record<string, string>) {
    const response = await searchRoute(
      new NextRequest(
        `http://localhost/api/search?${new URLSearchParams(params)}`,
      ),
    );
    expect(response.status).toBe(200);
    const body: { data: Awaited<ReturnType<typeof globalSearch>> } =
      await response.json();
    return body.data;
  }

  test("titles come before overviews that repeat the word", async () => {
    expect(await find("house")).toEqual([
      "House",
      "House of the Dragon",
      "House Party",
      "The Little House",
      "Greenhouse",
      "Avicii",
      "deadmau5",
    ]);
    expect(await find("HOUSE", 3)).toEqual([
      "House",
      "House of the Dragon",
      "House Party",
    ]);
  });

  test("a series comes before what belongs to it, also with a typo", async () => {
    const expected = [
      "Breaking Bad",
      "El Camino: A Breaking Bad Movie",
      "Pilot",
    ];
    expect(await find("breaking bad")).toEqual(expected);
    // The first search on a new connection, before pg_trgm is loaded
    await closeConnection();
    expect(await find("braking bad")).toEqual(expected);
    expect(await find("huose of the dragn", 1)).toEqual([
      "House of the Dragon",
    ]);
  });

  test("finds words of a title in any order, and after a hyphen", async () => {
    expect(await find("stone harry")).toEqual([
      "Harry Potter and the Philosopher's Stone",
    ]);
    expect(await find("man", 2)).toEqual(["Spider-Man", "Romance"]);
  });

  test("finds titles in any script, and original titles", async () => {
    for (const query of ["千と千尋", "千と千尋の神隠し", "神隠"]) {
      expect(await find(query)).toEqual(["Spirited Away"]);
    }
    expect(await find("сталкер")).toEqual(["Сталкер"]);
    expect(await find("ärlig")).toEqual(["Björn Ärlig"]);
  });

  test("accents, punctuation and symbols don't have to be typed", async () => {
    for (const [query, title] of [
      ["amelie", "Amélie"],
      ["bjorn arlig", "Björn Ärlig"],
      ["xmen", "X-Men"],
      ["x men", "X-Men"],
      ["spiderman", "Spider-Man"],
      ["oceans eleven", "Ocean's Eleven"],
      ["ocean’s eleven", "Ocean's Eleven"],
      ["fast and furious", "Fast & Furious"],
      ["tron", "Tron.1982.1080p"],
    ] as const) {
      const found = await globalSearch(serverId, query, viewerId);
      expect(found.items[0]).toMatchObject({ title, rank: 1 });
    }
  });

  test("finds the episodes of a series without its accents", async () => {
    expect(await find("pokemon")).toEqual(["Pokémon", "I Choose You"]);
    expect(await find("fast furious", 1)).toEqual(["Fast & Furious"]);
  });

  test("a whole word comes before the start of a longer one", async () => {
    expect(await find("her", 2)).toEqual(["Her Story", "Hercules"]);
  });

  test("leaves folders out, and calls only movies movies", async () => {
    const response = await searchRoute(
      new NextRequest("http://localhost/api/search?q=mixtape&format=ids"),
    );
    const { data } = await response.json();
    expect(data.movies).toEqual([]);
    expect(data.other).toHaveLength(1);
    expect(data.total).toBe(1);
  });

  test("a typed accent counts between titles that fit as well", async () => {
    expect(await find("då", 2)).toEqual(["Då och nu", "Da Capo"]);
    expect((await find("da", 2))[0]).toBe("Da Capo");
  });

  test("people come by how many titles they are in", async () => {
    const names = async (params: Record<string, string>) =>
      (await request({ limit: "10", ...params })).actors.map((a) => a.title);
    // More titles here, then the alphabet, and never who has none left
    expect(await names({ q: "nolan", type: "people" })).toEqual([
      "Zoë Nolan",
      "Adam Nolan",
      "Nolan North",
    ]);
    // By any of their credits, and a guest star acts too
    expect(await names({ q: "nolan", type: "actors" })).toEqual([
      "Nolan North",
      "Zoë Nolan",
    ]);
    expect(await names({ q: "nolan", type: "directors" })).toEqual([
      "Zoë Nolan",
      "Adam Nolan",
    ]);
    // Musicians only where everything is searched
    expect((await names({ q: "nolan" })).slice(-2)).toEqual([
      "Nolan Trio",
      "Nolan Band",
    ]);
    // An exact name brings no lookalikes, and an accent isn't needed
    expect(await names({ q: "zoe nolan", type: "people" })).toEqual([
      "Zoë Nolan",
    ]);
  });

  test("the ids format keeps the order of people over all lists", async () => {
    const response = await searchRoute(
      new NextRequest(
        "http://localhost/api/search?q=nolan&format=ids&type=people",
      ),
    );
    const { data } = await response.json();
    expect(data.people).toEqual(
      ["zoe", "adam", "north"].map((name) => `${name}-${suffix}`),
    );
    expect(data.actors).toEqual([`north-${suffix}`]);
    expect(data.writers).toEqual([]);
  });

  test("a title that fits keeps out those that only look a bit like it", async () => {
    expect(await find("christmaz")).toEqual(["Christmas Eve", "Christopher"]);
    expect(await find("christmas")).toEqual(["Christmas Eve"]);
  });

  test("one or two letters match the start of a word first", async () => {
    expect((await find("of")).slice(0, 2)).toEqual([
      "Of Mice and Men",
      "House of the Dragon",
    ]);
    expect((await find("of")).at(-1)).toBe("Lofty");
    expect(await find("sp", 1)).toEqual(["Spider-Man"]);
  });

  test("odd input is only text", async () => {
    expect((await find("100%"))[0]).toBe("100% Wolf");
    expect(await find("%")).toEqual(["100% Wolf"]);
    expect((await find("snake_case"))[0]).toBe("snake_case");
    expect(await find("e_c")).toEqual(["snake_case"]);
    expect(await find("AC\\DC (")).toEqual(["AC\\DC (Live)"]);
    expect((await find("philosopher's"))[0]).toStartWith("Harry Potter");
    expect((await find("  breaking \t bad\0 "))[0]).toBe("Breaking Bad");
    for (const query of ["   ", "\0", "' OR 1=1 --", "\\", "([*+?{", "😀"]) {
      expect(await find(query)).toEqual(
        query === "\\" ? ["AC\\DC (Live)"] : [],
      );
    }
    expect(await find("house ".repeat(5_000))).toBeArray();
    const found = await globalSearch(serverId, "0%", viewerId);
    expect(found.users.map((user) => user.title)).toEqual(["100% Viewer"]);
    expect((await globalSearch(serverId, "0_", viewerId)).users).toEqual([]);
  });

  test("keeps to the server, its libraries and what isn't deleted", async () => {
    for (const query of [
      "house",
      "house of secrets",
      "house of secrts",
      "house of another server",
      "demolished house",
      "demolishd house",
    ]) {
      const found = await find(query, 100);
      expect(found).not.toContain("House of Secrets");
      expect(found).not.toContain("House of Another Server");
      expect(found).not.toContain("Demolished House");
    }
  });

  test("the threshold for typos stays off the pooled connections", async () => {
    await Promise.all(
      Array.from({ length: 10 }, () => find("braking bad", 100)),
    );
    // A new connection only knows the setting once it has used pg_trgm
    const settings = await Promise.all(
      Array.from({ length: 40 }, () =>
        db.execute<{ value: string }>(
          sql`SELECT word_similarity('a', 'a'), current_setting('pg_trgm.word_similarity_threshold') AS value, pg_sleep(0.01)::text`,
        ),
      ),
    );
    expect(new Set(settings.map(([row]) => row?.value))).toEqual(
      new Set(["0.6"]),
    );
  });

  test("a type is chosen before the limit", async () => {
    const search = (type: string) =>
      request({ q: "winter", type, limit: "2" }).then((data) => ({
        items: data.items.map((item) => item.title),
        total: data.total,
      }));
    expect(await search("all")).toEqual({
      items: ["Winter", "Winter"],
      total: 2,
    });
    expect(await search("movies")).toEqual({ items: ["The Winter"], total: 1 });
    expect(await search("series")).toEqual({
      items: ["A Long Winter"],
      total: 1,
    });

    const director = await request({
      q: "bryan",
      type: "directors",
      limit: "1",
    });
    expect(director.actors.map((person) => person.title)).toEqual([
      "Bryan Singer",
    ]);
    expect(director.items).toEqual([]);
    const writer = await request({ q: "bryan", type: "writers", limit: "1" });
    expect(writer.actors.map((person) => person.title)).toEqual(["Obryan"]);
    const actors = await request({ q: "cranston bryan", type: "people" });
    expect(actors.actors[0]?.title).toBe("Bryan Cranston");
  });

  test("a limit that isn't a number falls back to the default", async () => {
    expect((await request({ q: "house", limit: "abc" })).items).toHaveLength(7);
  });

  test("history leads an ordinary user to a page they can open", async () => {
    const links = async (viewerUserId?: string) =>
      (
        await globalSearch(serverId, "house", viewerId, {}, viewerUserId)
      ).sessions.map((session) => session.href);
    // Without its title a play has no library, so an excluded one hides it
    expect(await links()).toEqual(["/history?search=House"]);
    expect(await links(viewerId)).toHaveLength(1);

    await db
      .update(servers)
      .set({ excludedLibraryIds: [] })
      .where(eq(servers.id, serverId));
    expect(await links()).toEqual([
      "/history?search=House",
      "/history?search=House",
    ]);
    const [film, unknown] = await links(viewerId);
    expect(film).toStartWith("/library/item-");
    expect(unknown).toBe(`/users/${viewerId}`);
  });
});
