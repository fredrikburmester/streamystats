import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  activities,
  activityLocations,
  closeConnection,
  db,
  type Server,
  servers,
  users,
} from "@streamystats/database";
import { eq, inArray } from "drizzle-orm";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";

mock.module("server-only", () => ({}));
const { getActivities } = await import("../activities");
const {
  getServerLocationStats,
  getServerLocations,
  getUserLocationHistory,
  getUserUniqueLocations,
} = await import("../locations");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)(
  "activity pages with overlapping activity ids",
  () => {
    const suffix = crypto.randomUUID();
    const activityId = `1-${suffix}`;
    const pendingId = `2-${suffix}`;
    const cities = ["Oslo", "Rome"];
    let fixtures: Server[] = [];

    beforeAll(async () => {
      if (!testUrl) return;
      await migrateTestDatabase(testUrl);
      await closeConnection();
      process.env.DATABASE_URL = testUrl;
      fixtures = await db
        .insert(servers)
        .values(
          cities.map((city) => ({
            name: city,
            url: `http://${city.toLowerCase()}.invalid/${suffix}`,
            apiKey: "fixture",
          })),
        )
        .returning();
      await db.insert(users).values(
        fixtures.map((server) => ({
          id: userOf(server),
          serverId: server.id,
          name: `Viewer in ${server.name}`,
        })),
      );
      await db.insert(activities).values(
        fixtures.flatMap((server) =>
          [activityId, pendingId].map((id) => ({
            id,
            serverId: server.id,
            userId: userOf(server),
            name: `Login in ${server.name}`,
            shortOverview: "IP address: 203.0.113.7",
            type: "SessionStarted",
            severity: "Information",
            date: new Date("2026-01-01T12:00:00Z"),
          })),
        ),
      );
      // The second activity is located on the second server only.
      await db.insert(activityLocations).values(
        fixtures.flatMap((server, index) =>
          (index === 0 ? [activityId] : [activityId, pendingId]).map((id) => ({
            serverId: server.id,
            activityId: id,
            ipAddress: "203.0.113.7",
            countryCode: server.name,
            country: server.name,
            city: server.name,
            latitude: index,
            longitude: index,
          })),
        ),
      );
    }, 60_000);

    afterAll(async () => {
      if (fixtures.length > 0) {
        await db.delete(servers).where(
          inArray(
            servers.id,
            fixtures.map((server) => server.id),
          ),
        );
      }
      await closeConnection();
      if (originalUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalUrl;
    });

    function userOf(server: Server): string {
      return `viewer-${server.id}-${suffix}`;
    }

    test("a country without a point on the map has no coordinates", async () => {
      const [server] = fixtures;
      const setPoint = (point: number | null) =>
        db
          .update(activityLocations)
          .set({ latitude: point, longitude: point })
          .where(eq(activityLocations.serverId, server.id));
      await setPoint(null);
      const places = [
        ...(await getServerLocations(server.id)),
        ...(await getUserUniqueLocations(server.id, userOf(server))),
      ];
      await setPoint(0);
      expect(places.map((place) => [place.latitude, place.longitude])).toEqual([
        [null, null],
        [null, null],
      ]);
    });

    test("every page shows a server's own activities and places only", async () => {
      for (const [index, server] of fixtures.entries()) {
        const located = index + 1;
        const log = await getActivities(server.id);
        expect(log.data.map((activity) => activity.name)).toEqual([
          `Login in ${server.name}`,
          `Login in ${server.name}`,
        ]);

        const map = await getServerLocations(server.id);
        expect(map.map((place) => [place.city, place.activityCount])).toEqual([
          [server.name, located],
        ]);

        const places = await getUserUniqueLocations(server.id, userOf(server));
        expect(
          places.map((place) => [place.city, place.activityCount]),
        ).toEqual([[server.name, located]]);

        const history = await getUserLocationHistory(server.id, userOf(server));
        expect(history.map((entry) => entry.city)).toEqual(
          Array(located).fill(server.name),
        );

        expect(await getServerLocationStats(server.id)).toMatchObject({
          totalLocatedActivities: located,
          pendingActivities: 2 - located,
          uniqueCountries: 1,
          uniqueCities: 1,
        });
      }
    });
  },
);
