export interface BecauseYouWatchedMatch {
  recommendationId: string;
  sourceId: string;
  similarity: number;
}

/**
 * Turn (recommendation, watched title) matches into the watched titles that
 * explain each recommendation, closest first.
 */
export function groupBecauseYouWatched<TCard extends { id: string }>({
  matches,
  cards,
  perRecommendation,
}: {
  matches: BecauseYouWatchedMatch[];
  cards: TCard[];
  perRecommendation: number;
}): Map<string, TCard[]> {
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const matchesByRecommendation = new Map<string, BecauseYouWatchedMatch[]>();

  for (const match of matches) {
    if (
      match.recommendationId === match.sourceId ||
      !Number.isFinite(match.similarity)
    ) {
      continue;
    }
    const existing = matchesByRecommendation.get(match.recommendationId);
    if (existing) {
      existing.push(match);
    } else {
      matchesByRecommendation.set(match.recommendationId, [match]);
    }
  }

  const result = new Map<string, TCard[]>();
  for (const [
    recommendationId,
    recommendationMatches,
  ] of matchesByRecommendation) {
    const ordered = [...recommendationMatches].sort(
      (left, right) =>
        right.similarity - left.similarity ||
        left.sourceId.localeCompare(right.sourceId),
    );

    const sources: TCard[] = [];
    const seen = new Set<string>();
    for (const match of ordered) {
      if (sources.length >= perRecommendation) break;
      if (seen.has(match.sourceId)) continue;
      const card = cardsById.get(match.sourceId);
      if (!card) continue;
      seen.add(match.sourceId);
      sources.push(card);
    }

    if (sources.length > 0) {
      result.set(recommendationId, sources);
    }
  }

  return result;
}
