"use server";

import {
  computeTasteProfile,
  db,
  type TasteProfileWindow,
} from "@streamystats/database";
import {
  hiddenRecommendations,
  items,
  sessions,
  userEmbeddings,
} from "@streamystats/database/schema";
import {
  and,
  cosineDistance,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
} from "drizzle-orm";
import { getBecauseYouWatched } from "./because-you-watched";
import { getStatisticsExclusions } from "./exclusions";
import {
  type RecommendationCardItem,
  recommendationItemCardSelect,
} from "./recommendation-card";

export interface RecommendationResult {
  item: RecommendationCardItem;
  similarity: number;
  /** Watched titles closest to the item: the "because you watched" explanation. */
  basedOn: RecommendationCardItem[];
}

/** Boost factor for items added in the last 14 days */
const FRESHNESS_BOOST = 1.1;
const FRESHNESS_WINDOW_DAYS = 14;

/**
 * Minimum similarity score to include in results.
 * Filters out noise from items with near-zero or negative cosine similarity.
 */
const MIN_SIMILARITY = 0.05;

async function getStoredProfileVector({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<number[] | null> {
  const [profile] = await db
    .select({ embedding: userEmbeddings.embedding })
    .from(userEmbeddings)
    .where(
      and(
        eq(userEmbeddings.userId, userId),
        eq(userEmbeddings.serverId, serverId),
      ),
    )
    .limit(1);
  return profile?.embedding ?? null;
}

/**
 * Rank movie and series candidates against the user's taste profile.
 *
 * Without a time window this uses the pre-computed profile. With one, the
 * profile is built from the sessions that started inside the window, so a
 * single watched item is enough to recommend something.
 *
 * @param targetType - "Movie" or "Series" — filters which items to recommend
 * @param includeBasedOn - fill `basedOn` with the watched titles behind each item
 */
export async function getProfileRecommendations({
  serverId,
  userId,
  targetType,
  limit,
  offset = 0,
  viewerUserId,
  timeWindow,
  includeBasedOn = true,
}: {
  serverId: number;
  userId: string;
  targetType: "Movie" | "Series" | "all";
  limit: number;
  offset?: number;
  viewerUserId?: string | null;
  timeWindow?: TasteProfileWindow;
  includeBasedOn?: boolean;
}): Promise<RecommendationResult[]> {
  const profileVector =
    timeWindow?.start || timeWindow?.end
      ? ((
          await computeTasteProfile({
            database: db,
            serverId,
            userId,
            now: Date.now(),
            window: timeWindow,
            minItems: 1,
          })
        )?.embedding ?? null)
      : await getStoredProfileVector({ serverId, userId });

  // No profile yet: the user-embeddings job has not run or there is no history.
  if (!profileVector?.some((value) => value !== 0)) {
    return [];
  }
  const { itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    viewerUserId === undefined ? userId : (viewerUserId ?? undefined),
  );

  // Keep exclusions in PostgreSQL so long histories never lose watched or
  // hidden titles. A time window changes taste, not what counts as watched.
  const hidden = db
    .select({ id: hiddenRecommendations.itemId })
    .from(hiddenRecommendations)
    .where(
      and(
        eq(hiddenRecommendations.serverId, serverId),
        eq(hiddenRecommendations.userId, userId),
        eq(hiddenRecommendations.itemId, items.id),
      ),
    );
  const watched = (column: typeof sessions.itemId | typeof sessions.seriesId) =>
    db
      .select({ id: column })
      .from(sessions)
      .where(
        and(
          eq(sessions.serverId, serverId),
          eq(sessions.userId, userId),
          eq(column, items.id),
        ),
      );

  const freshnessThreshold = new Date(
    Date.now() - FRESHNESS_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );

  // CASE guards the operator itself because PostgreSQL can reorder WHERE
  // predicates while a library contains embeddings from different models.
  const similarity = sql<number>`CASE
    WHEN vector_dims(${items.embedding}) = ${profileVector.length}
      AND vector_norm(${items.embedding}) > 0
    THEN 1 - (${cosineDistance(items.embedding, profileVector)})
  END`;
  const adjustedSimilarity = sql<number>`${similarity} * CASE
    WHEN ${items.createdAt} > ${freshnessThreshold.toISOString()}
    THEN ${FRESHNESS_BOOST}::float8 ELSE 1 END`;

  const conditions = [
    eq(items.serverId, serverId),
    targetType === "all"
      ? inArray(items.type, ["Movie", "Series"])
      : eq(items.type, targetType),
    isNull(items.deletedAt),
    isNotNull(items.embedding),
    sql`${similarity} > ${MIN_SIMILARITY}`,
    notExists(hidden),
    notExists(watched(sessions.itemId)),
    targetType === "Movie" ? undefined : notExists(watched(sessions.seriesId)),
    itemLibraryExclusion,
  ];

  const candidates = await db
    .select({
      item: recommendationItemCardSelect,
      similarity: adjustedSimilarity,
    })
    .from(items)
    .where(and(...conditions))
    .orderBy(desc(adjustedSimilarity))
    .limit(limit)
    .offset(offset);

  const basedOnByItem =
    includeBasedOn && candidates.length > 0
      ? await getBecauseYouWatched({
          serverId,
          userId,
          itemIds: candidates.map((row) => row.item.id),
          timeWindow,
          libraryExclusion: itemLibraryExclusion,
        }).catch((error: unknown) => {
          // The explanation is extra; the recommendations are still worth returning without it.
          console.error(
            `[recommendations] userId=${userId} action=basedOnFailed`,
            error,
          );
          return new Map<string, RecommendationCardItem[]>();
        })
      : new Map<string, RecommendationCardItem[]>();

  return candidates.map((row) => ({
    item: row.item,
    similarity: Number(row.similarity),
    basedOn: basedOnByItem.get(row.item.id) ?? [],
  }));
}
