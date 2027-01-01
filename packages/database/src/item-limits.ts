import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import { db } from "./connection";
import { type UserItemLimits, userItemLimits } from "./schema";

/** The part of a Jellyfin user's Policy that hides single items from them. */
export interface ItemLimitsPolicy {
  IsAdministrator?: boolean;
  MaxParentalRating?: number | null;
  MaxParentalSubRating?: number | null;
  BlockUnratedItems?: string[] | null;
  BlockedTags?: string[] | null;
  AllowedTags?: string[] | null;
  BlockedMediaFolders?: string[] | null;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A user's limits on single items, or null without any. Admins see everything
 * in Streamystats, so theirs don't count.
 */
export function getItemLimits(policy: ItemLimitsPolicy): UserItemLimits | null {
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
 * Records a user's limits, in the transaction that stores the user. When they
 * changed, the list of what the user may see goes with the old ones: they see
 * nothing until the job server has a new one.
 */
export async function saveItemLimits({
  tx,
  serverId,
  userId,
  policy,
}: {
  tx: Transaction;
  serverId: number;
  userId: string;
  policy: ItemLimitsPolicy;
}): Promise<void> {
  const limits = getItemLimits(policy);
  const isUser = and(
    eq(userItemLimits.serverId, serverId),
    eq(userItemLimits.userId, userId)
  );
  const [saved] = await tx
    .select({ limits: userItemLimits.limits })
    .from(userItemLimits)
    .where(isUser);
  if (isDeepStrictEqual(saved?.limits ?? null, limits)) return;

  await tx.delete(userItemLimits).where(isUser);
  if (limits) {
    await tx
      .insert(userItemLimits)
      .values({ serverId, userId, limits })
      .onConflictDoNothing();
  }
}
