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
import {
  activities,
  activityLocations,
  anomalyEvents,
  closeConnection,
  db,
  servers,
  userFingerprints,
  users,
  type Server,
} from "@streamystats/database";
import { and, asc, eq, inArray } from "drizzle-orm";
import { migrateTestDatabase } from "../../../../../packages/database/tests/setup";
import {
  calculateFingerprintsJob,
  correctStoredCountries,
  geolocateActivitiesJob,
} from "../../jobs/geolocation-jobs";
import locationRoutes from "../../routes/locations";
import { JellyfinClient, type JellyfinActivity } from "../client";
import { syncActivities, syncRecentActivities } from "./activities";

const testDatabaseUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;

describe.skipIf(!testDatabaseUrl)(
  "activities of two servers with the same ids",
  () => {
    let a: Server;
    let b: Server;

    beforeAll(async () => {
      if (!testDatabaseUrl) return;
      await migrateTestDatabase(testDatabaseUrl);
      await closeConnection();
      process.env.DATABASE_URL = testDatabaseUrl;
    }, 30_000);

    beforeEach(async () => {
      const suffix = crypto.randomUUID();
      const [first, second] = await db
        .insert(servers)
        .values(
          ["a", "b"].map((name) => ({
            name,
            url: `http://${name}.invalid/${suffix}`,
            apiKey: "test-only",
          })),
        )
        .returning();
      if (!first || !second) throw new Error("Failed to create test servers");
      a = first;
      b = second;
      await db.insert(users).values([
        { id: userOf(a), serverId: a.id, name: "Anna" },
        { id: userOf(b), serverId: b.id, name: "Bo" },
      ]);
      // A known country elsewhere, so each login below is an anomaly.
      await db.insert(userFingerprints).values(
        [a, b].map((server) => ({
          serverId: server.id,
          userId: userOf(server),
          knownCountries: ["SE"],
        })),
      );
    });

    afterEach(async () => {
      mock.restore();
      await db.delete(servers).where(inArray(servers.id, [a.id, b.id]));
    });

    afterAll(async () => {
      await closeConnection();
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
    });

    function userOf(server: Server): string {
      return `user-${server.id}`;
    }

    // Jellyfin counts from 1 on every server.
    function activityLog(server: Server, ip: string): JellyfinActivity[] {
      return ["2", "1"].map((id) => ({
        Id: id,
        Name: `${server.name} ${id}`,
        ShortOverview: `IP address: ${ip}`,
        Type: "SessionStarted",
        Date: `2026-01-0${id}T12:00:00Z`,
        Severity: "Information",
        UserId: userOf(server),
      }));
    }

    async function sync(server: Server, ip: string, recent = false) {
      spyOn(JellyfinClient.prototype, "getActivities").mockResolvedValue(
        activityLog(server, ip),
      );
      const run = recent ? syncRecentActivities : syncActivities;
      const result = await run(server, {
        maxPages: 1,
        apiRequestDelayMs: 0,
        intelligent: recent,
      });
      if (result.status !== "success") throw new Error("Activity sync failed");
      return result.data;
    }

    async function storedNames(server: Server) {
      const rows = await db
        .select({ name: activities.name })
        .from(activities)
        .where(eq(activities.serverId, server.id))
        .orderBy(asc(activities.id));
      return rows.map((row) => row.name);
    }

    async function expectLocations(server: Server, countryCode: string) {
      const response = await locationRoutes.request(
        `/servers/${server.id}/users/${userOf(server)}/locations`,
      );
      expect(await response.json()).toMatchObject({
        locations: ["2", "1"].map((id) => ({
          activityName: `${server.name} ${id}`,
          countryCode,
        })),
        pagination: { total: 2 },
      });
    }

    for (const recent of [false, true]) {
      test(`${recent ? "recent" : "full"} sync leaves the other server's activities alone`, async () => {
        await sync(a, "81.2.69.142", recent);
        const second = await sync(b, "8.8.8.8", recent);
        expect(second.activitiesInserted).toBe(2);
        expect(second.activitiesUpdated).toBe(0);
        await sync(a, "81.2.69.142");

        expect(await storedNames(a)).toEqual(["a 1", "a 2"]);
        expect(await storedNames(b)).toEqual(["b 1", "b 2"]);
      });
    }

    test("each activity gets the location of its own server's event", async () => {
      await sync(a, "81.2.69.142");
      expect(
        (await geolocateActivitiesJob({ data: { serverId: a.id } })).processed,
      ).toBe(2);
      await sync(b, "8.8.8.8");
      expect(
        (await geolocateActivitiesJob({ data: { serverId: b.id } })).processed,
      ).toBe(2);
      // Nothing is left over, or done twice
      expect(
        (await geolocateActivitiesJob({ data: { serverId: a.id } })).processed,
      ).toBe(0);

      await expectLocations(a, "GB");
      await expectLocations(b, "US");
      const stats = await (
        await locationRoutes.request(`/servers/${a.id}/locations/stats`)
      ).json();
      expect(stats).toMatchObject({
        totalLocatedActivities: 2,
        pendingActivities: 0,
        uniqueCountries: 1,
      });

      await calculateFingerprintsJob({ data: { serverId: a.id } });
      const [fingerprint] = await db
        .select()
        .from(userFingerprints)
        .where(eq(userFingerprints.serverId, a.id));
      expect(fingerprint?.knownCountries).toEqual(["GB"]);
      expect(fingerprint?.totalSessions).toBe(2);
    });

    test("stored locations move to the country their address is in now", async () => {
      await sync(a, "81.2.69.142");
      await geolocateActivitiesJob({ data: { serverId: a.id } });
      await sync(b, "81.2.69.142");
      await geolocateActivitiesJob({ data: { serverId: b.id } });
      await calculateFingerprintsJob({ data: { serverId: a.id } });

      const correct = () =>
        correctStoredCountries({ serverId: a.id, lookup: () => "SE" });
      expect(await correct()).toBe(1);
      expect(await correct()).toBe(0);

      await expectLocations(a, "SE");
      await expectLocations(b, "GB");
      const [location] = await db
        .select()
        .from(activityLocations)
        .where(eq(activityLocations.serverId, a.id));
      expect(location).toMatchObject({
        country: "Sweden",
        city: null,
        latitude: null,
        longitude: null,
      });
      const [fingerprint] = await db
        .select()
        .from(userFingerprints)
        .where(eq(userFingerprints.serverId, a.id));
      expect(fingerprint?.knownCountries).toEqual(["SE"]);
    });

    test("stored locations without a country get one", async () => {
      await sync(a, "81.2.69.142");
      await geolocateActivitiesJob({ data: { serverId: a.id } });
      await db
        .update(activityLocations)
        .set({ countryCode: null, country: null })
        .where(eq(activityLocations.serverId, a.id));

      expect(
        await correctStoredCountries({ serverId: a.id, lookup: () => "SE" }),
      ).toBe(1);
      await expectLocations(a, "SE");
    });

    test("deleting one server's activity keeps the anomaly and the other server's rows", async () => {
      await sync(a, "81.2.69.142");
      await geolocateActivitiesJob({ data: { serverId: a.id } });
      await sync(b, "8.8.8.8");
      await geolocateActivitiesJob({ data: { serverId: b.id } });
      const anomalies = (server: Server) =>
        db
          .select({
            type: anomalyEvents.anomalyType,
            activityId: anomalyEvents.activityId,
          })
          .from(anomalyEvents)
          .where(
            and(
              eq(anomalyEvents.serverId, server.id),
              eq(anomalyEvents.anomalyType, "new_country"),
            ),
          );
      const [found] = await anomalies(a);
      expect(found?.activityId).toBeString();
      const before = await anomalies(b);

      await db.delete(activities).where(eq(activities.serverId, a.id));

      expect(await anomalies(a)).toEqual([
        { type: "new_country", activityId: null },
      ]);
      expect(await anomalies(b)).toEqual(before);
      await expectLocations(b, "US");
      expect(
        await db
          .select()
          .from(activityLocations)
          .where(eq(activityLocations.serverId, a.id)),
      ).toEqual([]);
    });
  },
);
