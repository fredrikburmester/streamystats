import "server-only";

import { db, items, sessions, users } from "@streamystats/database";
import {
  and,
  count,
  eq,
  gte,
  isNotNull,
  lte,
  type SQL,
  sql,
  sum,
} from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { getStatisticsExclusions } from "./exclusions";
import { getServerTimezone } from "./server-time";
import { toSessionDateRange } from "./session-date-range";
import { cacheLifeForViewer } from "./viewer-cache";

export interface ClientStat {
  clientName: string;
  sessionCount: number;
  totalWatchTime: number; // in seconds
  uniqueUsers: number;
  uniqueDevices: number;
  transcodedSessions: number;
  directPlaySessions: number;
  transcodingRate: number; // percentage
}

export interface ClientPerUserStat {
  userId: string;
  userName: string;
  clientName: string;
  sessionCount: number;
  totalWatchTime: number;
}

export interface ClientPerDeviceStat {
  deviceName: string;
  deviceId: string;
  clientName: string;
  sessionCount: number;
  totalWatchTime: number;
}

export interface ClientTranscodingStat {
  clientName: string;
  totalSessions: number;
  transcodedSessions: number;
  directPlaySessions: number;
  transcodingRate: number;
}

export interface ClientStatisticsResponse {
  clientBreakdown: ClientStat[];
  clientsPerUser: ClientPerUserStat[];
  clientsPerDevice: ClientPerDeviceStat[];
  mostPopularClients: ClientStat[];
  transcodingByClient: ClientTranscodingStat[];
  totalSessions: number;
  uniqueClients: number;
  uniqueUsers: number;
  uniqueDevices: number;
}

export async function getClientStatistics({
  serverId,
  startDate,
  endDate,
  userId,
  viewerUserId,
}: {
  serverId: number;
  startDate?: string;
  endDate?: string;
  userId?: string;
  viewerUserId?: string;
}): Promise<ClientStatisticsResponse> {
  "use cache";
  cacheTag("user-analytics");
  cacheLifeForViewer(viewerUserId);
  cacheLife("days");
  cacheTag(`client-statistics-${serverId}`);

  // Get exclusion settings
  const { userExclusion, itemLibraryExclusion, requiresItemsJoin } =
    await getStatisticsExclusions(serverId, viewerUserId);

  const whereConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    isNotNull(sessions.clientName),
  ];

  const { start, end } = toSessionDateRange({
    startDate,
    endDate,
    timezone: await getServerTimezone(serverId),
  });
  if (start) {
    whereConditions.push(gte(sessions.startTime, start));
  }
  if (end) {
    whereConditions.push(lte(sessions.startTime, end));
  }
  if (userId) {
    whereConditions.push(eq(sessions.userId, userId));
  }

  // Add exclusion filters
  if (userExclusion) {
    whereConditions.push(userExclusion);
  }
  if (itemLibraryExclusion) {
    whereConditions.push(itemLibraryExclusion);
  }

  const itemsJoinCondition = and(
    eq(sessions.itemId, items.id),
    eq(sessions.serverId, items.serverId),
  );

  // Get all client statistics
  const clientStatsQuery = db
    .select({
      clientName: sessions.clientName,
      sessionCount: count(sessions.id),
      totalWatchTime: sum(sessions.playDuration),
      uniqueUsers: sql<number>`COUNT(DISTINCT ${sessions.userId})`,
      uniqueDevices: sql<number>`COUNT(DISTINCT ${sessions.deviceId})`,
      transcodedSessions: sql<number>`COUNT(CASE WHEN ${sessions.isTranscoded} IS TRUE THEN 1 END)`,
      directPlaySessions: sql<number>`COUNT(CASE WHEN ${sessions.isTranscoded} IS FALSE OR ${sessions.playMethod} = 'DirectPlay' THEN 1 END)`,
    })
    .from(sessions)
    .$dynamic();
  if (requiresItemsJoin) clientStatsQuery.innerJoin(items, itemsJoinCondition);
  const clientStats = await clientStatsQuery
    .where(and(...whereConditions))
    .groupBy(sessions.clientName)
    .orderBy(sql`COUNT(${sessions.id}) DESC`);

  // Get clients per user
  const clientsPerUserQuery = db
    .select({
      userId: sessions.userId,
      userName: users.name,
      clientName: sessions.clientName,
      sessionCount: count(sessions.id),
      totalWatchTime: sum(sessions.playDuration),
    })
    .from(sessions)
    .leftJoin(users, eq(sessions.userId, users.id))
    .$dynamic();
  if (requiresItemsJoin)
    clientsPerUserQuery.innerJoin(items, itemsJoinCondition);
  const clientsPerUser = await clientsPerUserQuery
    .where(and(...whereConditions))
    .groupBy(sessions.userId, users.name, sessions.clientName)
    .orderBy(sql`COUNT(${sessions.id}) DESC`);

  // Get clients per device
  const clientsPerDeviceQuery = db
    .select({
      deviceName: sessions.deviceName,
      deviceId: sessions.deviceId,
      clientName: sessions.clientName,
      sessionCount: count(sessions.id),
      totalWatchTime: sum(sessions.playDuration),
    })
    .from(sessions)
    .$dynamic();
  if (requiresItemsJoin)
    clientsPerDeviceQuery.innerJoin(items, itemsJoinCondition);
  const clientsPerDevice = await clientsPerDeviceQuery
    .where(and(...whereConditions))
    .groupBy(sessions.deviceName, sessions.deviceId, sessions.clientName)
    .orderBy(sql`COUNT(${sessions.id}) DESC`);

  // Get total counts
  const totalCountsQuery = db
    .select({
      total: count(sessions.id),
      uniqueClients: sql<number>`COUNT(DISTINCT ${sessions.clientName})`,
      uniqueUsers: sql<number>`COUNT(DISTINCT ${sessions.userId})`,
      uniqueDevices: sql<number>`COUNT(DISTINCT ${sessions.deviceId})`,
    })
    .from(sessions)
    .$dynamic();
  if (requiresItemsJoin) totalCountsQuery.innerJoin(items, itemsJoinCondition);
  const totalSessionsResult = await totalCountsQuery.where(
    and(...whereConditions),
  );

  const totalSessions = Number(totalSessionsResult[0]?.total || 0);
  const uniqueClients = Number(totalSessionsResult[0]?.uniqueClients || 0);
  const uniqueUsersCount = Number(totalSessionsResult[0]?.uniqueUsers || 0);
  const uniqueDevicesCount = Number(totalSessionsResult[0]?.uniqueDevices || 0);

  // Process client stats
  const processedClientStats: ClientStat[] = clientStats
    .filter((stat) => stat.clientName)
    .map((stat) => {
      const sessionCount = Number(stat.sessionCount || 0);
      const transcoded = Number(stat.transcodedSessions || 0);
      const transcodingRate =
        sessionCount > 0 ? (transcoded / sessionCount) * 100 : 0;

      return {
        clientName: stat.clientName || "Unknown",
        sessionCount,
        totalWatchTime: Number(stat.totalWatchTime || 0),
        uniqueUsers: Number(stat.uniqueUsers || 0),
        uniqueDevices: Number(stat.uniqueDevices || 0),
        transcodedSessions: transcoded,
        directPlaySessions: Number(stat.directPlaySessions || 0),
        transcodingRate,
      };
    });

  // Process clients per user
  const processedClientsPerUser: ClientPerUserStat[] = clientsPerUser
    .filter((stat) => stat.clientName && stat.userId)
    .map((stat) => ({
      userId: stat.userId || "",
      userName: stat.userName || "Unknown User",
      clientName: stat.clientName || "Unknown",
      sessionCount: Number(stat.sessionCount || 0),
      totalWatchTime: Number(stat.totalWatchTime || 0),
    }));

  // Process clients per device
  const processedClientsPerDevice: ClientPerDeviceStat[] = clientsPerDevice
    .filter((stat) => stat.clientName && stat.deviceId)
    .map((stat) => ({
      deviceName: stat.deviceName || "Unknown Device",
      deviceId: stat.deviceId || "",
      clientName: stat.clientName || "Unknown",
      sessionCount: Number(stat.sessionCount || 0),
      totalWatchTime: Number(stat.totalWatchTime || 0),
    }));

  // Derive transcoding stats from client stats (avoids redundant query)
  const processedTranscodingByClient: ClientTranscodingStat[] =
    processedClientStats.map((stat) => ({
      clientName: stat.clientName,
      totalSessions: stat.sessionCount,
      transcodedSessions: stat.transcodedSessions,
      directPlaySessions: stat.directPlaySessions,
      transcodingRate: stat.transcodingRate,
    }));

  return {
    clientBreakdown: processedClientStats,
    clientsPerUser: processedClientsPerUser,
    clientsPerDevice: processedClientsPerDevice,
    mostPopularClients: processedClientStats.slice(0, 10), // Top 10
    transcodingByClient: processedTranscodingByClient,
    totalSessions,
    uniqueClients,
    uniqueUsers: uniqueUsersCount,
    uniqueDevices: uniqueDevicesCount,
  };
}
