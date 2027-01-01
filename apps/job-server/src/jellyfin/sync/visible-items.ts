import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  db,
  items,
  type Server,
  type UserItemLimits,
  userItemLimits,
  userVisibleItems,
} from "@streamystats/database";
import { formatError } from "../../utils/format-error";
import { JellyfinClient, type JellyfinUserPolicy } from "../client";

const BATCH_SIZE = 1000;

// Listing a whole library is heavy, and ratings and tags seldom change
const MAX_AGE_MS = 60 * 60 * 1000;

/**
 * A user's limits on single items, or null without any. Admins see everything
 * in Streamystats, so theirs don't count.
 */
export function getItemLimits(
  policy: JellyfinUserPolicy = {}
): UserItemLimits | null {
  const limits: UserItemLimits = {
    maxParentalRating: policy.MaxParentalRating ?? null,
    maxParentalSubRating: policy.MaxParentalSubRating ?? null,
    blockUnratedItems: [...(policy.BlockUnratedItems ?? [])].sort(),
    blockedTags: [...(policy.BlockedTags ?? [])].sort(),
    allowedTags: [...(policy.AllowedTags ?? [])].sort(),
    blockedMediaFolders: [...(policy.BlockedMediaFolders ?? [])].sort(),
  };
  const hasLimits = Object.values(limits).some((limit) =>
    Array.isArray(limit) ? limit.length > 0 : limit !== null
  );
  return hasLimits && !policy.IsAdministrator ? limits : null;
}

/**
 * Records a user's limits. When they changed, the list of what the user may see
 * goes with the old ones: they see nothing until the next syncVisibleItems.
 */
export async function saveItemLimits({
  serverId,
  userId,
  policy,
}: {
  serverId: number;
  userId: string;
  policy: JellyfinUserPolicy | undefined;
}): Promise<void> {
  const limits = getItemLimits(policy);
  const isUser = and(
    eq(userItemLimits.serverId, serverId),
    eq(userItemLimits.userId, userId)
  );
  const [saved] = await db
    .select({ limits: userItemLimits.limits })
    .from(userItemLimits)
    .where(isUser);
  if (isDeepStrictEqual(saved?.limits ?? null, limits)) return;

  await db.transaction(async (tx) => {
    await tx.delete(userItemLimits).where(isUser);
    if (limits) {
      await tx.insert(userItemLimits).values({ serverId, userId, limits });
    }
  });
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
    .select({ id: userItemLimits.userId })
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
    );

  const errors: string[] = [];
  for (const user of limitedUsers) {
    try {
      const itemIds = await client.getVisibleItemIds(user.id);
      await replaceVisibleItems({
        serverId: server.id,
        userId: user.id,
        itemIds,
      });
    } catch (error) {
      console.error(
        `[visible-items-sync] server=${server.name} userId=${user.id} status=error error=${formatError(
          error
        )}`
      );
      errors.push(`Visible items of user ${user.id}: ${formatError(error)}`);
    }
  }
  return errors;
}

async function replaceVisibleItems({
  serverId,
  userId,
  itemIds,
}: {
  serverId: number;
  userId: string;
  itemIds: string[];
}): Promise<void> {
  await db.transaction(async (tx) => {
    // Jellyfin no longer lists deleted items, but their plays stay in the
    // history of those who could see them
    await tx.delete(userVisibleItems).where(
      and(
        eq(userVisibleItems.serverId, serverId),
        eq(userVisibleItems.userId, userId),
        inArray(
          userVisibleItems.itemId,
          tx
            .select({ id: items.id })
            .from(items)
            .where(and(eq(items.serverId, serverId), isNull(items.deletedAt)))
        )
      )
    );
    for (let i = 0; i < itemIds.length; i += BATCH_SIZE) {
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
                inArray(items.id, itemIds.slice(i, i + BATCH_SIZE))
              )
            )
        )
        .onConflictDoNothing();
    }
    await tx
      .update(userItemLimits)
      .set({ itemsSyncedAt: new Date() })
      .where(
        and(
          eq(userItemLimits.serverId, serverId),
          eq(userItemLimits.userId, userId)
        )
      );
  });
}
