/**
 * The providers whose id names one single title, per item type. Jellyfin stores
 * other ids next to them that many items share by design, like TmdbCollection on
 * every movie of a collection or MusicBrainzAlbumArtist on every track of an
 * artist, so a provider that isn't listed here never identifies an item.
 */
const IDENTITY_PROVIDERS = new Map<string, readonly string[]>([
  ["Movie", ["Imdb", "Tmdb", "Tvdb"]],
  ["Series", ["Imdb", "Tmdb", "Tvdb"]],
  ["Season", ["Imdb", "Tmdb", "Tvdb"]],
  ["Episode", ["Imdb", "Tmdb", "Tvdb"]],
  ["MusicVideo", ["Imdb", "Tmdb", "Tvdb"]],
  ["BoxSet", ["Tmdb"]],
  ["Audio", ["MusicBrainzTrack", "MusicBrainzRecording"]],
  ["MusicAlbum", ["MusicBrainzAlbum"]],
  ["MusicArtist", ["MusicBrainzArtist"]],
]);

/**
 * Keys that two items only have in common when they are the same title. The type
 * is part of the key because providers number movies, series and episodes
 * separately, so the same number can be a movie and a series.
 */
export function getIdentityKeys({
  type,
  providerIds,
}: {
  type: string;
  providerIds: unknown;
}): string[] {
  if (!providerIds || typeof providerIds !== "object") return [];

  const ids = new Map<string, unknown>(Object.entries(providerIds));
  const keys: string[] = [];
  for (const provider of IDENTITY_PROVIDERS.get(type) ?? []) {
    const id = ids.get(provider);
    if (typeof id === "string" && id) keys.push(`${type}:${provider}:${id}`);
  }
  return keys;
}
