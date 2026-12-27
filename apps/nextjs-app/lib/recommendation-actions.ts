"use server";

import { requireActionSession } from "./action-auth";
import {
  getSeasonalRecommendations,
  type SeasonalRecommendationResult,
} from "./db/seasonal-recommendations";
import {
  getSimilarSeries,
  hideSeriesRecommendation,
  type SeriesRecommendationItem,
} from "./db/similar-series-statistics";
import {
  getSimilarStatistics,
  hideRecommendation,
  type RecommendationItem,
} from "./db/similar-statistics";

interface NextPageParams {
  serverId: number;
  offset: number;
}

// The user and their library access always come from the session, never from
// the arguments.
async function getScope(serverId: number) {
  const session = await requireActionSession(serverId);
  return {
    serverId: session.serverId,
    userId: session.id,
    viewerUserId: session.isAdmin ? undefined : session.id,
  };
}

export async function getMovieRecommendationsAction({
  serverId,
  offset,
}: NextPageParams): Promise<RecommendationItem[]> {
  return await getSimilarStatistics({ ...(await getScope(serverId)), offset });
}

export async function getSeriesRecommendationsAction({
  serverId,
  offset,
}: NextPageParams): Promise<SeriesRecommendationItem[]> {
  return await getSimilarSeries({ ...(await getScope(serverId)), offset });
}

export async function getSeasonalRecommendationsAction({
  serverId,
  offset,
}: NextPageParams): Promise<SeasonalRecommendationResult | null> {
  const { userId: _, ...scope } = await getScope(serverId);
  return await getSeasonalRecommendations({ ...scope, offset });
}

export async function hideRecommendationAction(
  serverId: string | number,
  itemId: string,
) {
  const session = await requireActionSession(serverId);
  return await hideRecommendation(session.serverId, itemId);
}

export async function hideSeriesRecommendationAction(
  serverId: string | number,
  itemId: string,
) {
  const session = await requireActionSession(serverId);
  return await hideSeriesRecommendation(session.serverId, itemId);
}
