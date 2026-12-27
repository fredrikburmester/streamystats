"use client";

import { Monitor } from "lucide-react";
import type { SeriesRecommendationItem } from "@/lib/db/similar-series-statistics";
import {
  getSeriesRecommendationsAction,
  hideSeriesRecommendationAction,
} from "@/lib/recommendation-actions";
import type { ServerPublic } from "@/lib/types";
import { RecommendationsSection } from "./RecommendationsSection";

interface Props {
  data: SeriesRecommendationItem[];
  server: ServerPublic;
}

export const SimilarSeriesStatistics = ({ data, server }: Props) => {
  const fetchNextPage = async (offset: number) => {
    return getSeriesRecommendationsAction({ serverId: server.id, offset });
  };

  return (
    <RecommendationsSection
      title="Recommended Series for You"
      description="Personalized recommendations based on your viewing history"
      icon={Monitor}
      recommendations={data}
      server={server}
      onHideRecommendation={hideSeriesRecommendationAction}
      emptyMessage="No series recommendations available yet"
      fetchNextPage={fetchNextPage}
    />
  );
};
