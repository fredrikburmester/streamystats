import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  closeConnection,
  db,
  servers,
  sessions,
  userMerges,
  users,
} from "@streamystats/database";
import { and, eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { NextRequest } from "next/server";

mock.module("@/lib/api-auth", () => ({
  requireAdmin: async () => ({ error: null }),
}));
const { POST } = await import("../import/playback-reporting/route");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)("Playback Reporting import", () => {
  const suffix = crypto.randomUUID();
  const viewerId = `viewer-${suffix}`;
  const otherViewerId = `other-viewer-${suffix}`;
  let serverId = 0;
  let otherServerId = 0;

  const line = ({
    time = "2024-07-10 16:08:30.6262924",
    userId = viewerId,
    name = "Film",
  }) =>
    `${time}\t${userId}\tfilm\tMovie\t${name}\tDirectPlay\tWeb\tLaptop\t100`;

  const importFile = async ({
    content,
    name = "export.tsv",
    timeZone = "Europe/Stockholm",
  }: {
    content: string;
    name?: string;
    timeZone?: string;
  }) => {
    const body = new FormData();
    body.set("file", new File([content], name));
    body.set("timeZone", timeZone);
    const response = await POST(
      new NextRequest(
        `http://localhost/api/import/playback-reporting?serverId=${serverId}`,
        { method: "POST", body },
      ),
    );
    return response.json();
  };

  const findByName = (itemName: string) =>
    db
      .select()
      .from(sessions)
      .where(
        and(eq(sessions.serverId, serverId), eq(sessions.itemName, itemName)),
      );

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
    await db.insert(users).values([
      { id: viewerId, serverId, name: "Viewer" },
      { id: otherViewerId, serverId: otherServerId, name: "Elsewhere" },
    ]);
  });

  afterAll(async () => {
    await db
      .delete(servers)
      .where(inArray(servers.id, [serverId, otherServerId]));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  test("reads times in the chosen zone", async () => {
    const result = await importFile({
      content: [
        line({ name: "Summer", time: "2024-07-10 16:08:30.6262924" }),
        line({ name: "Winter", time: "2025-01-01 00:30:00" }),
      ].join("\n"),
    });
    expect(result).toMatchObject({ type: "success", importedCount: 2 });
    const [summer] = await findByName("Summer");
    expect(summer?.startTime?.toISOString()).toBe("2024-07-10T14:08:30.626Z");
    expect(summer?.endTime?.toISOString()).toBe("2024-07-10T14:10:10.626Z");
    const [winter] = await findByName("Winter");
    expect(winter?.startTime?.toISOString()).toBe("2024-12-31T23:30:00.000Z");
  });

  test("asks for a zone instead of guessing one", async () => {
    for (const timeZone of ["", "Nowhere/Town"]) {
      const content = line({ name: "No zone" });
      expect(await importFile({ content, timeZone })).toMatchObject({
        type: "error",
      });
    }
    expect(await findByName("No zone")).toHaveLength(0);
  });

  test("adds nothing the second time, whatever the zone", async () => {
    const content = line({ name: "Twice", time: "2024-07-12 20:00:00" });
    await importFile({ content });
    expect(await importFile({ content, timeZone: "Etc/UTC" })).toMatchObject({
      type: "success",
      importedCount: 0,
      existingCount: 1,
    });
    expect(await findByName("Twice")).toHaveLength(1);
  });

  test("recognizes a play an older version imported", async () => {
    const time = "2024-07-11 16:08:30.6262924";
    // How versions up to 2.23.5 made the id. Changing it doubles their plays.
    const id = createHash("sha256")
      .update(`${serverId}|${viewerId}|film|${time}|100`)
      .digest("hex")
      .slice(0, 32);
    await db.insert(sessions).values({
      id,
      serverId,
      userName: "Viewer",
      itemName: "Old import",
      startTime: new Date("2024-07-11T16:08:30.626Z"),
      completed: true,
      isPaused: false,
      isMuted: false,
      isActive: false,
      rawData: {},
    });
    const result = await importFile({
      content: line({ name: "Old import", time }),
    });
    expect(result).toMatchObject({ importedCount: 0, existingCount: 1 });
    const [old, ...more] = await findByName("Old import");
    expect(more).toHaveLength(0);
    expect(old?.startTime?.toISOString()).toBe("2024-07-11T16:08:30.626Z");
  });

  test("keeps the id of a user it doesn't know on this server", async () => {
    await importFile({
      content: [
        line({ name: "Unknown", userId: "gone" }),
        line({ name: "Other server", userId: otherViewerId }),
      ].join("\n"),
    });
    expect((await findByName("Unknown"))[0]).toMatchObject({
      userId: null,
      userServerId: "gone",
    });
    expect((await findByName("Other server"))[0]).toMatchObject({
      userId: null,
      userServerId: otherViewerId,
    });
  });

  test("gives a merged user's play to the account it was merged into", async () => {
    const retiredId = `retired-${suffix}`;
    await db.insert(userMerges).values({
      serverId,
      sourceUserId: retiredId,
      sourceName: "Old account",
      targetUserId: viewerId,
    });
    await importFile({ content: line({ name: "Merged", userId: retiredId }) });
    expect((await findByName("Merged"))[0]).toMatchObject({
      userId: viewerId,
      userName: "Viewer",
    });
  });

  test("reads numbers in a JSON file", async () => {
    const play = {
      timestamp: "2024-07-10 16:08:30",
      userId: viewerId,
      itemId: "film",
      itemName: "JSON",
    };
    const result = await importFile({
      name: "export.json",
      content: JSON.stringify([{ ...play, durationSeconds: 533 }]),
    });
    expect(result).toMatchObject({ importedCount: 1, skippedCount: 0 });
    expect((await findByName("JSON"))[0]?.playDuration).toBe(533);
  });
});
