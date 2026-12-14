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
  type SQL,
  sql,
} from "drizzle-orm";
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

  // Materialize both sides so each vector is fetched and normalized once per
  // batch. A zero vector has no cosine similarity and must not outrank negatives.
  const vectorColumns = {
    id: items.id,
    embedding: sql`l2_normalize(${items.embedding})`.as("embedding"),
    dims: sql`vector_dims(${items.embedding})`.as("dims"),
  };
  const validEmbedding = and(
    eq(items.serverId, serverId),
    isNotNull(items.embedding),
    sql`vector_norm(${items.embedding}) > 0`,
  );
  const recommended = db
    .select(vectorColumns)
    .from(items)
    .where(and(validEmbedding, inArray(items.id, itemIds)));
  const watched = db
    .select(vectorColumns)
    .from(items)
    .where(
      and(
        validEmbedding,
        inArray(items.type, ["Movie", "Series"]),
        isNull(items.deletedAt),
        inArray(items.id, watchedTitles),
        libraryExclusion,
      ),
    );

  // For unit vectors the negative inner product orders matches by descending
  // cosine similarity. Keep the per-item top three inside the lateral join.
  const matches = await db.execute<{
    recommendationId: string;
    sourceId: string;
    similarity: number;
  }>(sql`
    WITH recommended AS MATERIALIZED (${recommended}),
         watched AS MATERIALIZED (${watched})
    SELECT r.id AS "recommendationId", s.id AS "sourceId",
           -s.distance AS similarity
    FROM recommended r
    CROSS JOIN LATERAL (
      SELECT w.id, w.embedding <#> r.embedding AS distance
      FROM watched w
      WHERE w.id <> r.id AND w.dims = r.dims
      ORDER BY distance, w.id
      LIMIT ${SOURCES_PER_RECOMMENDATION}
    ) s
  `);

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
