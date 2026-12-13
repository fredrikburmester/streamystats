"use server";

import "server-only";

import { db } from "@streamystats/database";
import { hiddenRecommendations, items } from "@streamystats/database/schema";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";

import { getItemEmbeddingComparison } from "./embedding-comparison";
import { recommendationItemCardSelect } from "./recommendation-card";
import type { RecommendationResult } from "./recommendation-engine";
import { getMe } from "./users";

export type SeriesRecommendationItem = RecommendationResult;

export const revalidateSeriesRecommendations = async (
  serverId: number,
  userId?: string,
) => {
  revalidateTag(`series-recommendations-${serverId}`, "hours");
  if (userId) {
    revalidateTag(`series-recommendations-${serverId}-${userId}`, "hours");
  }
};

/**
 * Get series similar to a specific series (not user-based).
 */
export const getSimilarSeriesForItem = async (
  serverId: string | number,
  itemId: string,
  limit = 10,
): Promise<SeriesRecommendationItem[]> => {
  "use cache";
  cacheTag("user-analytics");
  cacheLife("hours");
  cacheTag(
    `series-recommendations-${serverId}`,
    `series-recommendations-item-${itemId}`,
  );

  try {
    const serverIdNum = Number(serverId);

    const [targetSeries] = await db
      .select({
        item: recommendationItemCardSelect,
        embedding: items.embedding,
      })
      .from(items)
      .where(
        and(
          eq(items.id, itemId),
          eq(items.serverId, serverIdNum),
          eq(items.type, "Series"),
          isNotNull(items.embedding),
        ),
      )
      .limit(1);

    if (!targetSeries?.embedding) {
      return [];
    }

    // Calculate cosine similarity with other series using indexed expression
    const { distance, dimensionFilter } = getItemEmbeddingComparison(
      targetSeries.embedding,
    );
    const similarity = sql<number>`1 - (${distance})`;

    const similarSeries = await db
      .select({
        item: recommendationItemCardSelect,
        similarity: similarity,
      })
      .from(items)
      .where(
        and(
          eq(items.serverId, serverIdNum),
          isNull(items.deletedAt),
          eq(items.type, "Series"),
          isNotNull(items.embedding),
          dimensionFilter,
          sql`${items.id} != ${itemId}`, // Exclude the target series itself
        ),
      )
      .orderBy(asc(distance))
      .limit(limit * 2); // Get more to filter for quality

    const qualifiedSimilarSeries = similarSeries.filter(
      (result) => Number(result.similarity) > 0.4,
    );

    return qualifiedSimilarSeries.slice(0, limit).map((result) => ({
      item: result.item,
      similarity: Number(result.similarity),
      basedOn: [targetSeries.item],
    }));
  } catch (error) {
    console.error("Error getting similar series for item:", error);
    return [];
  }
};

export const hideSeriesRecommendation = async (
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
        message: "Series recommendation already hidden",
      };
    }

    await db.insert(hiddenRecommendations).values({
      serverId: serverIdNum,
      userId: currentUser.id,
      itemId: itemId,
    });

    await revalidateSeriesRecommendations(serverIdNum, currentUser.id);

    return {
      success: true,
      error: false,
      message: "Series recommendation hidden successfully",
    };
  } catch (error) {
    console.error("Error hiding series recommendation:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
};
