import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  db,
  items,
  type Server,
  type UserItemLimits,
  userItemLimits,
  userVisibleItems,
} from "@streamystats/database";
import { formatError } from "../../utils/format-error";
import { JellyfinClient } from "../client";

const BATCH_SIZE = 1000;

// Listing a whole library is heavy, and ratings and tags seldom change
const MAX_AGE_MS = 60 * 60 * 1000;

// One user's list can fail by itself, but after this many in a row Jellyfin is
// down or too slow, and each try can take minutes
const MAX_FAILURES_IN_A_ROW = 2;

function isLimitedUser({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}) {
  return and(
    eq(userItemLimits.serverId, serverId),
    eq(userItemLimits.userId, userId)
  );
}

/**
 * Asks Jellyfin what each user with item limits may see, and records it. A
 * user whose list fails keeps the one they have. Returns the errors.
 */
export async function syncVisibleItems({
  server,
  client = JellyfinClient.fromServer(server),
  force = false,
}: {
  server: Server;
  client?: Pick<JellyfinClient, "getVisibleItemIds">;
  force?: boolean;
}): Promise<string[]> {
  const limitedUsers = await db
    .select({ id: userItemLimits.userId, limits: userItemLimits.limits })
    .from(userItemLimits)
    .where(
      and(
        eq(userItemLimits.serverId, server.id),
        force
          ? undefined
          : or(
              isNull(userItemLimits.itemsSyncedAt),
              lt(
                userItemLimits.itemsSyncedAt,
                new Date(Date.now() - MAX_AGE_MS)
              )
            )
      )
    )
    // Who has no list yet sees nothing, so they go first
    .orderBy(sql`${asc(userItemLimits.itemsSyncedAt)} NULLS FIRST`);

  const errors: string[] = [];
  let failuresInARow = 0;
  for (const user of limitedUsers) {
    try {
      const itemIds = await client.getVisibleItemIds(user.id);
      await replaceVisibleItems({
        serverId: server.id,
        userId: user.id,
        limits: user.limits,
        itemIds,
      });
      failuresInARow = 0;
    } catch (error) {
      console.error(
        `[visible-items-sync] server=${server.name} userId=${user.id} status=error error=${formatError(
          error
        )}`
      );
      // Try again at the next sync, not in an hour
      await db
        .update(userItemLimits)
        .set({ itemsSyncedAt: null })
        .where(isLimitedUser({ serverId: server.id, userId: user.id }));
      errors.push(`Visible items of user ${user.id}: ${formatError(error)}`);
      failuresInARow += 1;
      if (failuresInARow === MAX_FAILURES_IN_A_ROW) break;
    }
  }
  return errors;
}

async function replaceVisibleItems({
  serverId,
  userId,
  limits,
  itemIds,
}: {
  serverId: number;
  userId: string;
  limits: UserItemLimits;
  itemIds: string[];
}): Promise<void> {
  await db.transaction(async (tx) => {
    // Another sync may have saved new limits while Jellyfin was listing under
    // the old ones. This list is then out of date, and the next sync gets one.
    const [current] = await tx
      .select({ limits: userItemLimits.limits })
      .from(userItemLimits)
      .where(isLimitedUser({ serverId, userId }))
      .for("update");
    if (!isDeepStrictEqual(current?.limits, limits)) return;

    // Only the difference is written: a list can have tens of thousands of
    // rows, and is mostly the same as an hour ago. Jellyfin doesn't list
    // deleted items, but their plays stay in the history of those who could
    // see them, so their rows are left alone.
    const recorded = await tx
      .select({ itemId: userVisibleItems.itemId, deletedAt: items.deletedAt })
      .from(userVisibleItems)
      .innerJoin(
        items,
        and(
          eq(items.serverId, userVisibleItems.serverId),
          eq(items.id, userVisibleItems.itemId)
        )
      )
      .where(
        and(
          eq(userVisibleItems.serverId, serverId),
          eq(userVisibleItems.userId, userId)
        )
      );
    const listedIds = new Set(itemIds);
    const recordedIds = new Set(recorded.map((row) => row.itemId));
    const goneIds = recorded
      .filter((row) => row.deletedAt === null && !listedIds.has(row.itemId))
      .map((row) => row.itemId);
    const newIds = [...listedIds].filter((id) => !recordedIds.has(id));

    for (let i = 0; i < goneIds.length; i += BATCH_SIZE) {
      await tx
        .delete(userVisibleItems)
        .where(
          and(
            eq(userVisibleItems.serverId, serverId),
            eq(userVisibleItems.userId, userId),
            inArray(userVisibleItems.itemId, goneIds.slice(i, i + BATCH_SIZE))
          )
        );
    }
    for (let i = 0; i < newIds.length; i += BATCH_SIZE) {
      // Reads from the items table: an item without a row yet is left for the
      // next run
      await tx
        .insert(userVisibleItems)
        .select(
          tx
            .select({
              serverId: items.serverId,
              userId: sql<string>`${userId}::text`.as("user_id"),
              itemId: items.id,
            })
            .from(items)
            .where(
              and(
                eq(items.serverId, serverId),
                inArray(items.id, newIds.slice(i, i + BATCH_SIZE))
              )
            )
        )
        .onConflictDoNothing();
    }
    await tx
      .update(userItemLimits)
      .set({ itemsSyncedAt: new Date() })
      .where(isLimitedUser({ serverId, userId }));
  });
}
