import { describe, expect, test } from "bun:test";
import { getIdentityKeys } from "./item-identity";

describe("getIdentityKeys", () => {
  test("uses the ids that name one title", () => {
    expect(
      getIdentityKeys({
        type: "Movie",
        providerIds: { Tmdb: "1726", Imdb: "tt0371746" },
      })
    ).toEqual(["Movie:Imdb:tt0371746", "Movie:Tmdb:1726"]);
  });

  test("ignores ids that many items share", () => {
    expect(
      getIdentityKeys({ type: "Movie", providerIds: { TmdbCollection: "131292" } })
    ).toEqual([]);
    expect(
      getIdentityKeys({ type: "Episode", providerIds: { TvRage: "24493" } })
    ).toEqual([]);
    expect(
      getIdentityKeys({
        type: "Audio",
        providerIds: {
          MusicBrainzAlbum: "album",
          MusicBrainzAlbumArtist: "artist",
          MusicBrainzArtist: "artist",
          MusicBrainzReleaseGroup: "group",
          MusicBrainzTrack: "track",
        },
      })
    ).toEqual(["Audio:MusicBrainzTrack:track"]);
  });

  test("keeps a movie and a series with the same number apart", () => {
    const providerIds = { Tmdb: "1399" };
    expect(getIdentityKeys({ type: "Movie", providerIds })).not.toEqual(
      getIdentityKeys({ type: "Series", providerIds })
    );
  });

  test("has no keys without usable ids", () => {
    for (const providerIds of [null, undefined, "Imdb", {}, { Imdb: "" }, { Imdb: 5 }]) {
      expect(getIdentityKeys({ type: "Movie", providerIds })).toEqual([]);
    }
    expect(
      getIdentityKeys({ type: "Folder", providerIds: { Imdb: "tt0371746" } })
    ).toEqual([]);
  });
});
