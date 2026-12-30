import { describe, expect, test } from "bun:test";
import { type JellystatPlay, mapJellystatPlay } from "./jellystatPlays";

const map = (overrides: Partial<JellystatPlay>) => {
  const result = mapJellystatPlay({
    serverId: 1,
    play: {
      Id: "play",
      ActivityDateInserted: "2025-01-01T01:30:00.000Z",
      PlaybackDuration: "7200",
      MediaStreams: [
        { Type: "Video", Codec: "hevc", Width: 3840, Height: 2160 },
        { Type: "Audio", Codec: "truehd" },
      ],
      ...overrides,
    },
  });
  if ("skipped" in result) throw new Error(result.skipped);
  return result.session;
};

describe("mapJellystatPlay", () => {
  test("counts a direct stream as not transcoded, like the session poller", () => {
    expect(map({ PlayMethod: "DirectPlay" }).isTranscoded).toBe(false);
    expect(map({ PlayMethod: "DirectStream" }).isTranscoded).toBe(false);
    // Rows from before Jellystat stored stream data
    expect(map({}).isTranscoded).toBe(false);
    expect(map({ PlayMethod: "Transcode (v:h264 a:aac)" }).isTranscoded).toBe(
      true,
    );
  });

  test("takes what a play was transcoded to from TranscodingInfo", () => {
    expect(
      map({
        PlayMethod: "Transcode",
        TranscodingInfo: {
          VideoCodec: "h264",
          AudioCodec: "aac",
          Container: "ts",
          Width: 1920,
          Height: 1080,
          TranscodeReasons: ["VideoCodecNotSupported"],
        },
      }),
    ).toMatchObject({
      isTranscoded: true,
      videoCodec: "hevc",
      transcodingVideoCodec: "h264",
      transcodingAudioCodec: "aac",
      transcodingContainer: "ts",
      transcodingWidth: 1920,
      transcodeReasons: ["VideoCodecNotSupported"],
    });
    expect(map({ PlayMethod: "Transcode" })).toMatchObject({
      transcodingVideoCodec: null,
      transcodeReasons: ["Unknown"],
    });
  });

  test("links an episode to its series", () => {
    const episode = { EpisodeId: "episode", NowPlayingItemId: "series" };
    expect(map(episode)).toMatchObject({
      itemId: "episode",
      seriesId: "series",
    });
    expect(map({ ...episode, NowPlayingItemId: "episode" })).toMatchObject({
      itemId: "episode",
      seriesId: null,
    });
  });
});
