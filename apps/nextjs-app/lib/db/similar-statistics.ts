"use server";

import "server-only";

import { db, type TasteProfileWindow } from "@streamystats/database";
import { hiddenRecommendations, items } from "@streamystats/database/schema";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";

import { getItemEmbeddingComparison } from "./embedding-comparison";
import { recommendationItemCardSelect } from "./recommendation-card";
import {
  getProfileRecommendations,
  type RecommendationResult,
} from "./recommendation-engine";
import { getMe } from "./users";

export type RecommendationItem = RecommendationResult;

export async function getSimilarStatistics({
  serverId,
  userId,
  limit = 20,
  offset = 0,
  type = "all",
  viewerUserId,
  timeWindow,
  includeBasedOn = true,
}: {
  serverId: string | number;
  userId?: string;
  limit?: number;
  offset?: number;
  type?: "Movie" | "Series" | "all";
  viewerUserId?: string | null;
  timeWindow?: TasteProfileWindow;
  includeBasedOn?: boolean;
}): Promise<RecommendationItem[]> {
  const serverIdNum = Number(serverId);

  let targetUserId = userId;
  if (!targetUserId) {
    const currentUser = await getMe();
    if (currentUser && currentUser.serverId === serverIdNum) {
      targetUserId = currentUser.id;
    } else {
      return [];
    }
  }

  try {
    return await getProfileRecommendations({
      serverId: serverIdNum,
      userId: targetUserId,
      targetType: type,
      limit,
      offset,
      viewerUserId,
      timeWindow,
      includeBasedOn,
    });
  } catch (error) {
    console.error("Error getting recommendations:", error);
    return [];
  }
}

export const revalidateRecommendations = async (
  serverId: number,
  userId?: string,
) => {
  revalidateTag(`recommendations-${serverId}`, "hours");
  if (userId) {
    revalidateTag(`recommendations-${serverId}-${userId}`, "hours");
  }
};

/**
 * Get items similar to a specific item (not user-based)
 */
export const getSimilarItemsForItem = async (
  serverId: string | number,
  itemId: string,
  limit = 10,
): Promise<RecommendationItem[]> => {
  "use cache";
  cacheTag("user-analytics");
  cacheLife("hours");
  cacheTag(`recommendations-${serverId}`, `recommendations-item-${itemId}`);

  try {
    const serverIdNum = Number(serverId);

    // Get the target item with its embedding
    const [targetItem] = await db
      .select({
        item: recommendationItemCardSelect,
        embedding: items.embedding,
      })
      .from(items)
      .where(
        and(
          eq(items.id, itemId),
          eq(items.serverId, serverIdNum),
          isNotNull(items.embedding),
        ),
      )
      .limit(1);

    if (!targetItem?.embedding) {
      return [];
    }

    // Calculate cosine similarity with other items of the same type using indexed expression
    const { distance, dimensionFilter } = getItemEmbeddingComparison(
      targetItem.embedding,
    );
    const similarity = sql<number>`1 - (${distance})`;

    const similarItems = await db
      .select({
        item: recommendationItemCardSelect,
        similarity: similarity,
      })
      .from(items)
      .where(
        and(
          eq(items.serverId, serverIdNum),
          isNull(items.deletedAt),
          eq(items.type, targetItem.item.type),
          isNotNull(items.embedding),
          dimensionFilter,
          sql`${items.id} != ${itemId}`, // Exclude the target item itself
        ),
      )
      .orderBy(asc(distance))
      .limit(limit * 2); // Get more to filter for quality

    const qualifiedSimilarItems = similarItems.filter(
      (result) => Number(result.similarity) > 0.4,
    );

    return qualifiedSimilarItems.slice(0, limit).map((result) => ({
      item: result.item,
      similarity: Number(result.similarity),
      basedOn: [targetItem.item],
    }));
  } catch (error) {
    console.error("Error getting similar items for item:", error);
    return [];
  }
};

export const hideRecommendation = async (
  serverId: string | number,
  itemId: string,
) => {
  try {
    const currentUser = await getMe();
    if (!currentUser || currentUser.serverId !== Number(serverId)) {
      return {
        success: false,
        error: "User not found or not authorized for this server",
      };
    }

    const serverIdNum = Number(serverId);

    const existingHidden = await db
      .select()
      .from(hiddenRecommendations)
      .where(
        and(
          eq(hiddenRecommendations.serverId, serverIdNum),
          eq(hiddenRecommendations.userId, currentUser.id),
          eq(hiddenRecommendations.itemId, itemId),
        ),
      )
      .limit(1);

    if (existingHidden.length > 0) {
      return {
        success: true,
        error: false,
        message: "Recommendation already hidden",
      };
    }

    await db.insert(hiddenRecommendations).values({
      serverId: serverIdNum,
      userId: currentUser.id,
      itemId: itemId,
    });

    await revalidateRecommendations(serverIdNum, currentUser.id);

    return {
      success: true,
      error: false,
      message: "Recommendation hidden successfully",
    };
  } catch (error) {
    console.error("Error hiding recommendation:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};
