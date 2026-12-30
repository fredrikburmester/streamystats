import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  items,
  libraries,
  servers,
  sessions,
  userMerges,
  users,
} from "@streamystats/database";
import { eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { NextRequest } from "next/server";

mock.module("@/lib/api-auth", () => ({
  requireAdmin: async () => ({ error: null }),
}));
const { POST } = await import("../import/jellystats/route");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)("Jellystat import", () => {
  const suffix = crypto.randomUUID();
  const filmId = `film-${suffix}`;
  const libraryId = `movies-${suffix}`;
  const viewerId = `viewer-${suffix}`;
  let serverId = 0;
  let otherServerId = 0;

  const play = (overrides: Record<string, unknown> = {}) => ({
    Id: crypto.randomUUID(),
    UserId: viewerId,
    UserName: "Viewer",
    Client: "Web",
    DeviceName: "Laptop",
    NowPlayingItemId: filmId,
    NowPlayingItemName: "Film",
    EpisodeId: null,
    // Jellystat exports bigint columns as strings
    PlaybackDuration: "7200",
    ActivityDateInserted: "2025-01-01T01:30:00.000Z",
    PlayMethod: "DirectPlay",
    TranscodingInfo: null,
    imported: false,
    ...overrides,
  });

  const upload = async (body: string, id = serverId) => {
    const response = await POST(
      new NextRequest(`http://localhost/api/import/jellystats?serverId=${id}`, {
        method: "POST",
        body,
      }),
    );
    return { status: response.status, body: await response.json() };
  };

  /** The backup format up to Jellystat 1.1.11: an object of rows per table. */
  const importPlays = (plays: unknown[], id = serverId) =>
    upload(
      JSON.stringify([
        { jf_libraries: [{ Id: "library" }] },
        { jf_playback_activity: plays },
      ]),
      id,
    );

  const find = async (id: string) =>
    (await db.select().from(sessions).where(eq(sessions.id, id)))[0];

  // toMatchObject takes any two dates for equal
  const findTimes = async (id: string) => {
    const session = await find(id);
    return [session?.startTime?.toISOString(), session?.endTime?.toISOString()];
  };

  const insertItem = (id: string) =>
    db.insert(items).values({
      id,
      serverId,
      libraryId,
      name: "Film",
      type: "Movie",
      isFolder: false,
      rawData: {},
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
    const created = await db
      .insert(servers)
      .values(
        ["first", "second"].map((name) => ({
          name,
          url: `http://${name}.invalid/${suffix}`,
          apiKey: "fixture",
        })),
      )
      .returning();
    serverId = created[0]?.id ?? 0;
    otherServerId = created[1]?.id ?? 0;
    await db
      .insert(libraries)
      .values({ id: libraryId, serverId, name: "Movies", type: "movies" });
    await db.insert(users).values({ id: viewerId, serverId, name: "Viewer" });
    await insertItem(filmId);
  });

  afterAll(async () => {
    await db
      .delete(servers)
      .where(inArray(servers.id, [serverId, otherServerId]));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  test("keeps a play whose item or user is not in the database", async () => {
    const known = play();
    const noItem = play({ NowPlayingItemId: `gone-${suffix}` });
    const noUser = play({ UserId: `left-${suffix}`, UserName: "Left" });
    const { body } = await importPlays([known, noItem, noUser]);

    expect(body).toMatchObject({
      success: true,
      imported_count: 3,
      total_count: 3,
      error_count: 0,
    });
    expect(await find(known.Id)).toMatchObject({
      itemId: filmId,
      userId: viewerId,
    });
    expect(await find(noItem.Id)).toMatchObject({
      itemId: null,
      itemName: "Film",
      userId: viewerId,
    });
    expect(await find(noUser.Id)).toMatchObject({
      itemId: filmId,
      userId: null,
      userServerId: `left-${suffix}`,
      userName: "Left",
    });
  });

  test("gives a play its link when it is imported again after the sync", async () => {
    const lateId = `late-${suffix}`;
    const early = play({ NowPlayingItemId: lateId });
    await importPlays([early]);
    expect((await find(early.Id))?.itemId).toBeNull();

    await insertItem(lateId);
    const { body } = await importPlays([early]);
    expect(body).toMatchObject({ imported_count: 0, existing_count: 1 });
    expect((await find(early.Id))?.itemId).toBe(lateId);
  });

  test("gives a merged user's play to the account it was merged into", async () => {
    const retiredId = `retired-${suffix}`;
    await db.insert(userMerges).values({
      serverId,
      sourceUserId: retiredId,
      sourceName: "Old account",
      targetUserId: viewerId,
    });
    const old = play({ UserId: retiredId, UserName: "Old account" });
    await importPlays([old]);
    expect(await find(old.Id)).toMatchObject({
      userId: viewerId,
      userName: "Viewer",
    });
  });

  test("imports plays Jellystat took from Playback Reporting, per server", async () => {
    const copied = play({ Id: "1", imported: true, PlayMethod: "DirectPlay" });
    expect((await importPlays([copied])).body.imported_count).toBe(1);
    expect((await importPlays([copied])).body).toMatchObject({
      imported_count: 0,
      existing_count: 1,
    });
    expect((await importPlays([copied], otherServerId)).body).toMatchObject({
      imported_count: 1,
    });
    // The plugin's date is the start of the play, not its end
    expect(
      await findTimes(`jellystat-playback-reporting:${serverId}:1`),
    ).toEqual(["2025-01-01T01:30:00.000Z", "2025-01-01T03:30:00.000Z"]);
  });

  test("does not repeat plays from the plugin's own export", async () => {
    await db.insert(sessions).values({
      id: `plugin-${suffix}`,
      serverId,
      userId: viewerId,
      itemId: filmId,
      userName: "Viewer",
      playDuration: 5431,
      startTime: new Date("2024-06-01T18:00:00.000Z"),
      completed: true,
      isPaused: false,
      isMuted: false,
      isActive: false,
      rawData: {
        source: "playback_reporting",
        originalData: { userId: viewerId, itemId: filmId },
      },
    });
    const copied = {
      imported: true,
      ActivityDateInserted: "2024-06-01T20:00:00.000Z",
    };
    const { body } = await importPlays([
      play({ ...copied, Id: "10", PlaybackDuration: "5431" }),
      play({ ...copied, Id: "11", PlaybackDuration: "5432" }),
    ]);
    expect(body).toMatchObject({ imported_count: 1, existing_count: 1 });
  });

  test("stores the date in the file as the end of the play", async () => {
    const newYear = play();
    await importPlays([newYear]);
    expect(await findTimes(newYear.Id)).toEqual([
      "2024-12-31T23:30:00.000Z",
      "2025-01-01T01:30:00.000Z",
    ]);
  });

  test("leaves a play from an older version as it is", async () => {
    const old = play();
    const end = new Date(old.ActivityDateInserted);
    await db.insert(sessions).values({
      id: old.Id,
      serverId,
      userId: viewerId,
      itemId: filmId,
      userName: "Viewer",
      playDuration: 7200,
      startTime: end,
      endTime: end,
      completed: false,
      isPaused: false,
      isMuted: false,
      isActive: true,
      rawData: old,
    });
    const before = await find(old.Id);
    const { body } = await importPlays([old]);
    expect(body).toMatchObject({ imported_count: 0, existing_count: 1 });
    expect(JSON.stringify(await find(old.Id))).toBe(JSON.stringify(before));
  });

  test("skips and counts plays without a usable duration", async () => {
    const { body } = await importPlays([
      play(),
      play({ PlaybackDuration: "-300" }),
      play({ PlaybackDuration: "2592000" }),
    ]);
    expect(body).toMatchObject({
      imported_count: 1,
      skipped_count: 2,
      error_count: 0,
    });
  });

  test("reads the backup format of Jellystat 1.1.12", async () => {
    // Longer than one chunk, with characters that could be cut in two
    const plays = Array.from({ length: 400 }, () =>
      play({ NowPlayingItemName: "Tröst\u2028och läkedom ".repeat(20) }),
    );
    const lines = [
      { type: "table", table: "jf_libraries" },
      { type: "row", table: "jf_libraries", data: { Id: "library" } },
      { type: "table", table: "jf_playback_activity" },
      ...plays.map((data) => ({
        type: "row",
        table: "jf_playback_activity",
        data,
      })),
    ];
    const { body } = await upload(
      `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    );
    expect(body).toMatchObject({
      success: true,
      imported_count: 400,
      total_count: 400,
    });
    expect((await find(plays[399]?.Id ?? ""))?.itemName).toBe(
      plays[399]?.NowPlayingItemName,
    );
  });

  test("says so when nothing could be imported", async () => {
    for (const file of [
      "",
      JSON.stringify([{ jf_libraries: [{ Id: "library" }] }]),
      '{"type":"table","table":"jf_libraries"}\n',
      '{"type":"row",\n',
    ]) {
      const { status, body } = await upload(file);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(body.success).toBe(false);
    }
    const { status, body } = await importPlays([
      play({ ActivityDateInserted: "never" }),
    ]);
    expect(status).toBe(400);
    expect(body).toMatchObject({ success: false, imported_count: 0 });
  });
});
