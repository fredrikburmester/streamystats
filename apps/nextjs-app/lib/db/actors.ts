import "server-only";
import {
  db,
  itemPeople,
  items,
  people,
  sessions,
} from "@streamystats/database";
import { and, count, eq, inArray, isNotNull, sql, sum } from "drizzle-orm";
import type { ActorDetailsResponse, ActorItem } from "./actor-types";
import { creditedItemId } from "./episode-credits";
import { getStatisticsExclusions } from "./exclusions";
import { itemSummaryColumns } from "./row-columns";

export type {
  ActorDetailsResponse,
  ActorItem,
  ActorStats,
  PersonFromDb,
} from "./actor-types";
export {
  getItemCast,
  getItemDirectors,
  getItemPeopleGrouped,
  getItemWriters,
} from "./actor-types";

/**
 * Get actor/person details with all items they appear in and statistics
 * Uses the normalized people and item_people tables for fast lookups
 */
export const getActorDetails = async ({
  serverId,
  actorId,
  viewerUserId,
}: {
  serverId: number;
  actorId: string;
  viewerUserId?: string;
}): Promise<ActorDetailsResponse | null> => {
  // Get exclusion settings
  const exclusions = await getStatisticsExclusions(serverId, viewerUserId);

  // Get the person info from the people table
  const personResult = await db
    .select()
    .from(people)
    .where(and(eq(people.id, actorId), eq(people.serverId, serverId)))
    .limit(1);

  if (personResult.length === 0) {
    return null;
  }

  const personInfo = personResult[0];

  // Get all items for this person via the junction table
  // type is stored per item-person relationship, so we select it here
  const itemsWithRoles = await db
    .select({
      item: itemSummaryColumns,
      role: itemPeople.role,
      type: itemPeople.type,
    })
    .from(itemPeople)
    .innerJoin(
      items,
      and(
        eq(itemPeople.itemId, items.id),
        eq(itemPeople.serverId, items.serverId),
      ),
    )
    .where(
      and(
        eq(itemPeople.personId, actorId),
        eq(itemPeople.serverId, serverId),
        sql`${items.deletedAt} IS NULL`,
        exclusions.itemLibraryExclusion,
      ),
    )
    .orderBy(itemPeople.sortOrder);

  if (itemsWithRoles.length === 0) {
    return null;
  }

  // Every played title the person is credited on. A show itself is never
  // played, and its plays are those of the episodes the person is in.
  const plays = await db
    .select({
      itemId: items.id,
      seriesId: items.seriesId,
      views: count(sessions.id),
      watchTime: sum(sessions.playDuration),
    })
    .from(sessions)
    .innerJoin(
      items,
      and(eq(sessions.itemId, items.id), eq(sessions.serverId, items.serverId)),
    )
    .where(
      and(
        eq(sessions.serverId, serverId),
        isNotNull(sessions.playDuration),
        inArray(
          sql`CASE WHEN ${items.type} = 'Episode' THEN ${creditedItemId} ELSE ${items.id} END`,
          db
            .select({ id: itemPeople.itemId })
            .from(itemPeople)
            .where(
              and(
                eq(itemPeople.personId, actorId),
                eq(itemPeople.serverId, serverId),
              ),
            ),
        ),
        exclusions.userExclusion,
        exclusions.itemLibraryExclusion,
      ),
    )
    .groupBy(items.id, items.seriesId);

  const addUp = (rows: typeof plays) => ({
    totalViews: rows.reduce((total, row) => total + row.views, 0),
    totalWatchTime: rows.reduce(
      (total, row) => total + Number(row.watchTime ?? 0),
      0,
    ),
  });

  // Someone with two credits on a title, like its writer and director, has a
  // row for each
  const titles = new Map<string, ActorItem>();
  for (const { item, role } of itemsWithRoles) {
    if (titles.has(item.id)) continue;
    titles.set(item.id, {
      item,
      role: role ?? undefined,
      ...addUp(
        plays.filter((row) =>
          item.type === "Series"
            ? row.seriesId === item.id
            : row.itemId === item.id,
        ),
      ),
    });
  }
  const itemsWithStats = [...titles.values()].sort(
    (a, b) => b.totalWatchTime - a.totalWatchTime,
  );

  // Added up per play, as a show and its episodes are both among the titles
  const { totalViews, totalWatchTime } = addUp(
    plays.filter(
      (row) =>
        titles.has(row.itemId) ||
        (row.seriesId !== null && titles.has(row.seriesId)),
    ),
  );

  // Get the most common type for this person across all their items
  // (since type is per item-person relationship now)
  const typeCounts = new Map<string, number>();
  for (const { type } of itemsWithRoles) {
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
  }
  let primaryType = "Unknown";
  let maxCount = 0;
  for (const [type, typeCount] of typeCounts) {
    if (typeCount > maxCount) {
      maxCount = typeCount;
      primaryType = type;
    }
  }

  return {
    id: personInfo.id,
    name: personInfo.name,
    type: primaryType,
    primaryImageTag: personInfo.primaryImageTag ?? undefined,
    totalItems: itemsWithStats.length,
    totalViews,
    totalWatchTime,
    items: itemsWithStats,
  };
};
