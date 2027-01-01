import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import {
  globalSearch,
  isSearchFilterType,
  type SearchResult,
  type SearchResults,
} from "@/lib/db/search";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Categorized IDs response format for Jellyfin API integration
 * Each category contains Jellyfin IDs that can be used with Jellyfin API
 */
export type SearchIdsResponse = {
  movies: string[];
  series: string[];
  episodes: string[];
  seasons: string[];
  audio: string[];
  actors: string[];
  directors: string[];
  writers: string[];
  // Everyone found, producers and composers too, best match first
  people: string[];
  // Playlists, home videos, audiobooks and whatever else has no list
  other: string[];
  total: number;
};

const emptyIdsResponse: SearchIdsResponse = {
  movies: [],
  series: [],
  episodes: [],
  seasons: [],
  audio: [],
  actors: [],
  directors: [],
  writers: [],
  people: [],
  other: [],
  total: 0,
};

const emptyFullResponse: SearchResults = {
  items: [],
  users: [],
  watchlists: [],
  activities: [],
  sessions: [],
  actors: [],
  total: 0,
};

/**
 * Categorize items by their subtype
 */
function categorizeItems(items: SearchResult[]): {
  movies: SearchResult[];
  series: SearchResult[];
  episodes: SearchResult[];
  seasons: SearchResult[];
  audio: SearchResult[];
  other: SearchResult[];
} {
  const result = {
    movies: [] as SearchResult[],
    series: [] as SearchResult[],
    episodes: [] as SearchResult[],
    seasons: [] as SearchResult[],
    audio: [] as SearchResult[],
    other: [] as SearchResult[],
  };

  for (const item of items) {
    switch (item.subtype) {
      case "Movie":
        result.movies.push(item);
        break;
      case "Series":
        result.series.push(item);
        break;
      case "Episode":
        result.episodes.push(item);
        break;
      case "Season":
        result.seasons.push(item);
        break;
      case "Audio":
      case "MusicAlbum":
      case "MusicArtist":
      case "MusicVideo":
        result.audio.push(item);
        break;
      default:
        result.other.push(item);
    }
  }

  return result;
}

/**
 * Categorize actors/people by their subtype
 */
function categorizePeople(actors: SearchResult[]): {
  actors: SearchResult[];
  directors: SearchResult[];
  writers: SearchResult[];
} {
  const result = {
    actors: [] as SearchResult[],
    directors: [] as SearchResult[],
    writers: [] as SearchResult[],
  };

  for (const person of actors) {
    switch (person.subtype) {
      case "Director":
        result.directors.push(person);
        break;
      case "Writer":
        result.writers.push(person);
        break;
      case "Actor":
      case "GuestStar":
        result.actors.push(person);
        break;
    }
  }

  return result;
}

/**
 * GET /api/search
 * Global search across all entity types
 *
 * Query params:
 * - q: search query (required)
 * - limit: max results per category (default: 10, max: 100)
 * - format: response format - "full" (default) or "ids"
 *   - "full": returns complete search results with metadata
 *   - "ids": returns only Jellyfin item/actor IDs categorized by type
 * - type: filter by type (optional)
 *   - "all" (default), "media", "movies", "series", "episodes", "audio"
 *   - "people", "actors", "directors", "writers"
 *   - "users", "watchlists", "activities", "sessions"
 *
 * Examples:
 *   GET /api/search?q=matrix&limit=20
 *   GET /api/search?q=keanu&type=actors&format=ids&limit=5
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  const { session } = auth;
  const searchParams = request.nextUrl.searchParams;

  const query = searchParams.get("q");
  const format = searchParams.get("format") || "full";
  const typeParam = searchParams.get("type");
  const type = isSearchFilterType(typeParam) ? typeParam : "all";

  if (!query || query.trim() === "") {
    if (format === "ids") {
      return jsonResponse(
        {
          error: "Search query is required",
          data: emptyIdsResponse,
        },
        400,
      );
    }
    return jsonResponse(
      {
        error: "Search query is required",
        data: emptyFullResponse,
      },
      400,
    );
  }

  const requestedLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const limit = Number.isNaN(requestedLimit)
    ? 10
    : Math.min(100, Math.max(1, requestedLimit));

  const viewerUserId = session.isAdmin ? undefined : session.id;
  const results = await globalSearch(
    session.serverId,
    query.trim(),
    session.id,
    {
      itemLimit: limit,
      userLimit: limit,
      watchlistLimit: limit,
      activityLimit: limit,
      sessionLimit: limit,
      actorLimit: limit,
      type,
    },
    viewerUserId,
  );

  // Return IDs-only format for Jellyfin API integration
  if (format === "ids") {
    const categorizedItems = categorizeItems(results.items);
    const categorizedPeople = categorizePeople(results.actors);

    const idsResponse: SearchIdsResponse = {
      movies: categorizedItems.movies.slice(0, limit).map((i) => i.id),
      series: categorizedItems.series.slice(0, limit).map((i) => i.id),
      episodes: categorizedItems.episodes.slice(0, limit).map((i) => i.id),
      seasons: categorizedItems.seasons.slice(0, limit).map((i) => i.id),
      audio: categorizedItems.audio.slice(0, limit).map((i) => i.id),
      actors: categorizedPeople.actors.slice(0, limit).map((p) => p.id),
      directors: categorizedPeople.directors.slice(0, limit).map((p) => p.id),
      writers: categorizedPeople.writers.slice(0, limit).map((p) => p.id),
      people: results.actors.map((p) => p.id),
      other: categorizedItems.other.map((i) => i.id),
      total: results.items.length + results.actors.length,
    };
    return jsonResponse({ data: idsResponse });
  }

  // Return full format (default)
  return jsonResponse({ data: results });
}
