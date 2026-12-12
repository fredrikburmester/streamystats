import "server-only";

import {
  db,
  itemLibraries,
  items,
  sessions,
  userEmbeddings,
  users,
} from "@streamystats/database";
import {
  and,
  cosineDistance,
  desc,
  eq,
  isNotNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { getStatisticsExclusions } from "./exclusions";

export interface ItemAudienceMember {
  userId: string;
  userName: string;
  similarity: number;
  hasWatched: boolean;
}

const DEFAULT_AUDIENCE_SIZE = 10;

/** Same floor the recommendations use: below it a match is noise. */
const MIN_AUDIENCE_SIMILARITY = 0.05;

/**
 * Users whose taste profile sits closest to an item, best match first. Only
 * users who can open one of the item's libraries are considered.
 */
export async function getItemAudience({
  serverId,
  itemId,
  limit = DEFAULT_AUDIENCE_SIZE,
}: {
  serverId: number;
  itemId: string;
  limit?: number;
}): Promise<ItemAudienceMember[]> {
  const [item] = await db
    .select({
      embedding: items.embedding,
      libraryId: items.libraryId,
      type: items.type,
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverId),
        eq(items.id, itemId),
        isNotNull(items.embedding),
      ),
    )
    .limit(1);

  if (!item?.embedding || (item.type !== "Movie" && item.type !== "Series")) {
    return [];
  }

  const [recordedLibraries, { usersTableExclusion }] = await Promise.all([
    db
      .select({ libraryId: itemLibraries.libraryId })
      .from(itemLibraries)
      .where(
        and(
          eq(itemLibraries.serverId, serverId),
          eq(itemLibraries.itemId, itemId),
        ),
      ),
    getStatisticsExclusions(serverId),
  ]);

  const libraryIds = [
    ...new Set([
      item.libraryId,
      ...recordedLibraries.map((row) => row.libraryId),
    ]),
  ];
  const libraryArray = sql`ARRAY[${sql.join(
    libraryIds.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;
  // A great match is no use to someone who can't open the item's library.
  const canOpenItem = or(
    eq(users.isAdministrator, true),
    eq(users.enableAllFolders, true),
    sql`${users.enabledFolders} && ${libraryArray}`,
  );

  const hasWatched = sql<boolean>`EXISTS (
    SELECT 1 FROM ${sessions}
    WHERE ${sessions.serverId} = ${serverId}
      AND ${sessions.userId} = ${users.id}
      AND (${sessions.itemId} = ${itemId} OR ${sessions.seriesId} = ${itemId})
  )`;
  const similarity = sql<number>`1 - (${cosineDistance(
    userEmbeddings.embedding,
    item.embedding,
  )})`;

  const conditions: SQL[] = [
    eq(userEmbeddings.serverId, serverId),
    eq(users.isDisabled, false),
    sql`vector_dims(${userEmbeddings.embedding}) = ${item.embedding.length}`,
  ];
  if (canOpenItem) conditions.push(canOpenItem);
  if (usersTableExclusion) conditions.push(usersTableExclusion);

  const rows = await db
    .select({
      userId: users.id,
      userName: users.name,
      similarity,
      hasWatched,
    })
    .from(userEmbeddings)
    .innerJoin(
      users,
      and(
        eq(users.id, userEmbeddings.userId),
        eq(users.serverId, userEmbeddings.serverId),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(similarity))
    .limit(limit);

  // Filtered here, not in SQL: Postgres may evaluate a distance filter before
  // the dimension check and fail on a profile from another embedding model.
  return rows
    .map((row) => ({
      userId: row.userId,
      userName: row.userName,
      similarity: Number(row.similarity),
      hasWatched: Boolean(row.hasWatched),
    }))
    .filter((member) => member.similarity > MIN_AUDIENCE_SIMILARITY);
}
