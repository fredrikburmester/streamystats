import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  items,
  libraries,
  type Server,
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
  revalidatePath: () => {},
}));

const { getUserHistory } = await import("../history");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)("the history on a user's page", () => {
  const suffix = crypto.randomUUID();
  const userId = `user-${suffix}`;
  let server: Server;

  const find = async (options: Parameters<typeof getUserHistory>[2]) => {
    const history = await getUserHistory(server.id, userId, {
      sortBy: "start_time",
      sortOrder: "asc",
      ...options,
    });
    expect(Number(history.totalCount)).toBe(history.data.length);
    return history.data.map((row) => row.session.itemName);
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
    const [created] = await db
      .insert(servers)
      .values({
        name: `History ${suffix}`,
        url: `http://history.invalid/${suffix}`,
        apiKey: "fixture",
      })
      .returning();
    if (!created) throw new Error("Missing server");
    server = created;
    const serverId = server.id;
    const libraryId = `library-${suffix}`;
    await db
      .insert(libraries)
      .values({ serverId, id: libraryId, name: "Library", type: "mixed" });
    await db.insert(users).values({ serverId, id: userId, name: "Someone" });

    const plays = [
      { name: "Pilot", type: "Episode", seriesName: "The Bear", day: 1 },
      { name: "Heat", type: "Movie", seriesName: null, day: 2 },
      { name: "Imagine", type: "Audio", seriesName: null, day: 3 },
    ];
    for (const { name, type, seriesName, day } of plays) {
      const itemId = `${name}-${suffix}`;
      await db.insert(items).values({
        serverId,
        id: itemId,
        libraryId,
        name,
        type,
        seriesName,
        isFolder: false,
        rawData: {},
      });
      await db.insert(sessions).values({
        id: `play-${itemId}`,
        serverId,
        userId,
        userName: "Someone",
        itemId,
        itemName: name,
        deviceName: type === "Audio" ? "Phone" : "TV",
        clientName: type === "Movie" ? "Jellyfin Web" : "Streamyfin",
        playMethod: type === "Movie" ? "Transcode" : "DirectPlay",
        playDuration: 600,
        startTime: new Date(`2026-03-0${day}T12:00:00Z`),
        endTime: new Date(`2026-03-0${day}T12:10:00Z`),
        completed: true,
        isPaused: false,
        isMuted: false,
        isActive: false,
        rawData: {},
      });
    }
  }, 30_000);

  afterAll(async () => {
    if (server) await db.delete(servers).where(eq(servers.id, server.id));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  test("is found by title, series, client and device", async () => {
    expect(await find({ search: "pilot" })).toEqual(["Pilot"]);
    expect(await find({ search: "the bear" })).toEqual(["Pilot"]);
    expect(await find({ search: " bear " })).toEqual(["Pilot"]);
    expect(await find({ search: "jellyfin web" })).toEqual(["Heat"]);
    expect(await find({ search: "phone" })).toEqual(["Imagine"]);
    expect(await find({ search: "   " })).toEqual(["Pilot", "Heat", "Imagine"]);
    expect(await find({ search: "nothing" })).toEqual([]);
  });

  test("is filtered by type, device, client, play method and date", async () => {
    expect(await find({ itemType: "Movie" })).toEqual(["Heat"]);
    expect(await find({ itemType: "Movie,Audio" })).toEqual([
      "Heat",
      "Imagine",
    ]);
    expect(await find({ itemType: "!Movie" })).toEqual(["Pilot", "Imagine"]);
    expect(await find({ itemType: "Series" })).toEqual(["Pilot"]);
    expect(await find({ itemType: "all" })).toEqual([
      "Pilot",
      "Heat",
      "Imagine",
    ]);
    expect(await find({ deviceName: "TV" })).toEqual(["Pilot", "Heat"]);
    expect(await find({ clientName: "!Streamyfin" })).toEqual(["Heat"]);
    expect(await find({ playMethod: "DirectPlay" })).toEqual([
      "Pilot",
      "Imagine",
    ]);
    expect(
      await find({ startDate: "2026-03-02", endDate: "2026-03-02" }),
    ).toEqual(["Heat"]);
    expect(
      await find({ search: "bear", itemType: "Episode", deviceName: "TV" }),
    ).toEqual(["Pilot"]);
  });
});
