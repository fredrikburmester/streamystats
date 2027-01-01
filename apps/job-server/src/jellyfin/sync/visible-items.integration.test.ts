import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { fileURLToPath } from "node:url";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import {
  closeConnection,
  db,
  getItemLimits,
  items,
  libraries,
  saveItemLimits,
  servers,
  type Server,
  userItemLimits,
  users,
  userVisibleItems,
} from "@streamystats/database";
import { JellyfinClient } from "../client";
import { syncUsers } from "./users";
import { syncVisibleItems } from "./visible-items";

test("limits are null without any, and for admins", () => {
  expect(getItemLimits({})).toBeNull();
  expect(
    getItemLimits({
      MaxParentalRating: null,
      BlockedTags: [],
      AllowedTags: [],
      BlockUnratedItems: [],
    })
  ).toBeNull();
  expect(getItemLimits({ MaxParentalRating: 0 })?.maxParentalRating).toBe(0);
  expect(getItemLimits({ BlockedTags: ["b", "a"] })?.blockedTags).toEqual([
    "a",
    "b",
  ]);
  expect(
    getItemLimits({ MaxParentalRating: 10, IsAdministrator: true })
  ).toBeNull();
});

// Use a dedicated database: this suite runs migrations.
const testDatabaseUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("what a user with limits may see", () => {
  const suffix = crypto.randomUUID();
  const kid = `kid-${suffix}`;
  const policy = { MaxParentalRating: 10 };
  let server: Server;
  // What Jellyfin lists for the kid. Without a list, it fails.
  let listing: string[] | undefined;
  let requests: number;
  const client = {
    getVisibleItemIds: async () => {
      requests += 1;
      if (!listing) throw new Error("Jellyfin is down");
      return listing;
    },
  };

  const save = (next: { MaxParentalRating?: number }) =>
    db.transaction((tx) =>
      saveItemLimits({ tx, serverId: server.id, userId: kid, policy: next })
    );
  const visible = async () =>
    (
      await db
        .select({ itemId: userVisibleItems.itemId })
        .from(userVisibleItems)
        .where(eq(userVisibleItems.userId, kid))
        .orderBy(asc(userVisibleItems.itemId))
    ).map((row) => row.itemId);

  beforeAll(async () => {
    if (!testDatabaseUrl || !new URL(testDatabaseUrl).pathname.endsWith("_test"))
      throw new Error("Use a dedicated database ending in _test");
    await closeConnection();
    process.env.DATABASE_URL = testDatabaseUrl;
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/drizzle", import.meta.url)
      ),
    });
    const [created] = await db
      .insert(servers)
      .values({
        name: "Limits",
        url: `http://limits.invalid/${suffix}`,
        apiKey: "fixture",
      })
      .returning();
    if (!created) throw new Error("Missing server");
    server = created;
    const serverId = server.id;
    await db
      .insert(libraries)
      .values({ serverId, id: suffix, name: "Movies", type: "movies" });
    await db.insert(users).values({ serverId, id: kid, name: "Kid" });
    await db.insert(items).values(
      ["a", "b", "c"].map((id) => ({
        serverId,
        id,
        libraryId: suffix,
        name: id,
        type: "Movie",
        isFolder: false,
        rawData: {},
      }))
    );
  });

  beforeEach(async () => {
    await save({});
    await db
      .update(items)
      .set({ deletedAt: null })
      .where(eq(items.serverId, server.id));
    listing = ["a", "b"];
    requests = 0;
  });

  afterAll(async () => {
    if (server) await db.delete(servers).where(eq(servers.id, server.id));
    await closeConnection();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  test("is asked of Jellyfin only for users with limits", async () => {
    expect(await syncVisibleItems({ server, client })).toEqual([]);
    expect(requests).toBe(0);
    await save(policy);
    listing = ["a", "b", "not-synced-yet"];
    expect(await syncVisibleItems({ server, client })).toEqual([]);
    expect(await visible()).toEqual(["a", "b"]);
  });

  test("is asked again after an hour, or when forced", async () => {
    await save(policy);
    await syncVisibleItems({ server, client });
    await save(policy);
    await syncVisibleItems({ server, client });
    expect(requests).toBe(1);

    listing = ["b", "c"];
    await syncVisibleItems({ server, client, force: true });
    expect(await visible()).toEqual(["b", "c"]);

    listing = ["c"];
    await db
      .update(userItemLimits)
      .set({ itemsSyncedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(eq(userItemLimits.userId, kid));
    await syncVisibleItems({ server, client });
    expect(await visible()).toEqual(["c"]);
  });

  test("is nothing once the limits change, until Jellyfin answers", async () => {
    await save(policy);
    await syncVisibleItems({ server, client });
    await save({ MaxParentalRating: 5 });
    expect(await visible()).toEqual([]);
    listing = undefined;
    expect(await syncVisibleItems({ server, client })).toHaveLength(1);
    expect(await visible()).toEqual([]);
    listing = ["a"];
    await syncVisibleItems({ server, client });
    expect(await visible()).toEqual(["a"]);
  });

  test("is not taken from a list made under older limits", async () => {
    await save(policy);
    const changing = {
      getVisibleItemIds: async () => {
        await save({ MaxParentalRating: 5 });
        return ["a", "b", "c"];
      },
    };
    await syncVisibleItems({ server, client: changing });
    expect(await visible()).toEqual([]);
    listing = ["a"];
    await syncVisibleItems({ server, client });
    expect(await visible()).toEqual(["a"]);
  });

  test("stays as it was when Jellyfin fails, and keeps deleted titles", async () => {
    await save(policy);
    await syncVisibleItems({ server, client });
    listing = undefined;
    await syncVisibleItems({ server, client, force: true });
    expect(await visible()).toEqual(["a", "b"]);
    // The next sync tries again, without waiting an hour
    await syncVisibleItems({ server, client });
    expect(requests).toBe(3);

    await db.update(items).set({ deletedAt: new Date() }).where(eq(items.id, "a"));
    listing = ["b"];
    await syncVisibleItems({ server, client, force: true });
    expect(await visible()).toEqual(["a", "b"]);
  });

  test("writes only what changed", async () => {
    await save(policy);
    await syncVisibleItems({ server, client });
    const rowVersions = async () =>
      db
        .select({
          itemId: userVisibleItems.itemId,
          version: sql<string>`xmin::text`,
        })
        .from(userVisibleItems)
        .where(eq(userVisibleItems.userId, kid))
        .orderBy(asc(userVisibleItems.itemId));
    const before = await rowVersions();
    listing = ["a", "b", "c"];
    await syncVisibleItems({ server, client, force: true });
    const after = await rowVersions();
    expect(after.slice(0, 2)).toEqual(before);
    expect(after).toHaveLength(3);
  });

  test("starts with who has no list, and stops when Jellyfin keeps failing", async () => {
    const others = ["x", "y", "z"].map((name) => `${name}-${suffix}`);
    await db
      .insert(users)
      .values(others.map((id) => ({ serverId: server.id, id, name: id })));
    await save(policy);
    await syncVisibleItems({ server, client });
    for (const userId of others) {
      await db.transaction((tx) =>
        saveItemLimits({ tx, serverId: server.id, userId, policy })
      );
    }
    const asked: string[] = [];
    const failing = {
      getVisibleItemIds: async (userId: string) => {
        asked.push(userId);
        throw new Error("Jellyfin is down");
      },
    };
    await syncVisibleItems({ server, client: failing, force: true });
    expect(asked).toHaveLength(2);
    expect(asked).not.toContain(kid);
    await db.delete(users).where(inArray(users.id, others));
  });

  test("comes with the user sync, page by page", async () => {
    let policyInJellyfin: object | undefined = { MaxParentalRating: 10 };
    const pages: string[] = [];
    const jellyfin = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const { pathname, searchParams } = new URL(request.url);
        if (pathname === "/Users")
          return Response.json([
            { Id: kid, Name: "Kid", Policy: policyInJellyfin },
          ]);
        if (pathname !== "/Items" || searchParams.get("UserId") !== kid)
          return new Response(null, { status: 404 });
        const start = Number(searchParams.get("StartIndex"));
        const limit = Number(searchParams.get("Limit"));
        pages.push(`${start}+${limit}`);
        return Response.json({
          Items: ["a", "b", "c"]
            .slice(start, start + limit)
            .map((Id) => ({ Id })),
          TotalRecordCount: 3,
        });
      },
    });
    try {
      const live = { ...server, url: jellyfin.url.origin };
      expect((await syncUsers(live)).status).toBe("success");
      expect(await visible()).toEqual(["a", "b", "c"]);

      // A user without a policy keeps the limits they had
      policyInJellyfin = undefined;
      await syncUsers(live);
      expect(await visible()).toEqual(["a", "b", "c"]);

      pages.length = 0;
      expect(
        await JellyfinClient.fromServer(live).getVisibleItemIds(kid, 2)
      ).toEqual(["a", "b", "c"]);
      expect(pages).toEqual(["0+2", "2+2"]);
    } finally {
      await jellyfin.stop(true);
    }
  });
});
