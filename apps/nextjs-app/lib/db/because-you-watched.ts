import "server-only";

import { db, type TasteProfileWindow } from "@streamystats/database";
import { items, sessions } from "@streamystats/database/schema";
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { groupBecauseYouWatched } from "@/lib/because-you-watched";
import {
  type RecommendationCardItem,
  recommendationItemCardSelect,
} from "./recommendation-card";

/** A title watched for less than this is a bounce, not a reason to recommend anything. */
const MIN_SOURCE_PLAY_SECONDS = 20 * 60;

const SOURCES_PER_RECOMMENDATION = 3;

/**
 * For each recommended item, the titles from the user's history that sit
 * closest to it in embedding space: the "because you watched" explanation.
 */
export async function getBecauseYouWatched({
  serverId,
  userId,
  itemIds,
  timeWindow,
  libraryExclusion,
}: {
  serverId: number;
  userId: string;
  itemIds: string[];
  timeWindow?: TasteProfileWindow;
  libraryExclusion?: SQL;
}): Promise<Map<string, RecommendationCardItem[]>> {
  if (itemIds.length === 0) {
    return new Map();
  }

  // Episodes have no embeddings, so watching an episode counts as watching its series.
  const watchedTitleId = sql<string>`COALESCE(${sessions.seriesId}, ${sessions.itemId})`;
  const sessionConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, userId),
    isNotNull(sessions.playDuration),
  ];
  if (timeWindow?.start) {
    sessionConditions.push(gte(sessions.startTime, timeWindow.start));
  }
  if (timeWindow?.end) {
    sessionConditions.push(lte(sessions.startTime, timeWindow.end));
  }

  const watchedTitles = db
    .select({ id: watchedTitleId })
    .from(sessions)
    .where(and(...sessionConditions))
    .groupBy(watchedTitleId)
    .having(sql`SUM(${sessions.playDuration}) >= ${MIN_SOURCE_PLAY_SECONDS}`);

  const recommended = alias(items, "recommended");
  const distance = sql<number>`${items.embedding} <=> ${recommended.embedding}`;

  const sources = db
    .select({
      sourceId: sql<string>`${items.id}`.as("source_id"),
      similarity: sql<number>`1 - (${distance})`.as("source_similarity"),
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverId),
        inArray(items.type, ["Movie", "Series"]),
        isNull(items.deletedAt),
        isNotNull(items.embedding),
        ne(items.id, recommended.id),
        sql`vector_dims(${items.embedding}) = vector_dims(${recommended.embedding})`,
        inArray(items.id, watchedTitles),
        libraryExclusion,
      ),
    )
    .orderBy(distance)
    .limit(SOURCES_PER_RECOMMENDATION)
    .as("sources");

  const matches = await db
    .select({
      recommendationId: recommended.id,
      sourceId: sources.sourceId,
      similarity: sources.similarity,
    })
    .from(recommended)
    .innerJoinLateral(sources, sql`true`)
    .where(
      and(
        eq(recommended.serverId, serverId),
        inArray(recommended.id, itemIds),
        isNotNull(recommended.embedding),
      ),
    );

  if (matches.length === 0) {
    return new Map();
  }

  const sourceIds = [...new Set(matches.map((match) => match.sourceId))];
  const cards = await db
    .select(recommendationItemCardSelect)
    .from(items)
    .where(and(eq(items.serverId, serverId), inArray(items.id, sourceIds)));

  return groupBecauseYouWatched({
    matches: matches.map((match) => ({
      ...match,
      similarity: Number(match.similarity),
    })),
    cards,
    perRecommendation: SOURCES_PER_RECOMMENDATION,
  });
}
