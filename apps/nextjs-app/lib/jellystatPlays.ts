import type { NewSession } from "@streamystats/database/schema";

/** The parts of a `jf_playback_activity` row in a Jellystat backup we read. */
export interface JellystatPlay {
  Id: string;
  /** Written by Jellystat when the play ended, see `mapJellystatPlay`. */
  ActivityDateInserted: string;
  /** Seconds. A bigint column, so Jellystat exports it as a string. */
  PlaybackDuration?: number | string | null;
  UserId?: string | null;
  UserName?: string | null;
  /** The series for an episode, otherwise the item itself. */
  NowPlayingItemId?: string | null;
  NowPlayingItemName?: string | null;
  EpisodeId?: string | null;
  SeasonId?: string | null;
  SeriesName?: string | null;
  Client?: string | null;
  DeviceName?: string | null;
  DeviceId?: string | null;
  ApplicationVersion?: string | null;
  RemoteEndPoint?: string | null;
  IsPaused?: boolean | null;
  PlayMethod?: string | null;
  MediaStreams?: readonly MediaStream[] | null;
  TranscodingInfo?: TranscodingInfo | null;
  PlayState?: PlayState | null;
  /** True for plays Jellystat copied from the Playback Reporting plugin. */
  imported?: boolean | null;
}

interface MediaStream {
  Type?: string;
  Codec?: string;
  BitRate?: number;
  Width?: number;
  Height?: number;
  Channels?: number;
  SampleRate?: number;
  VideoRange?: string;
}

interface TranscodingInfo {
  AudioCodec?: string;
  VideoCodec?: string;
  Container?: string;
  IsVideoDirect?: boolean;
  IsAudioDirect?: boolean;
  Bitrate?: number;
  CompletionPercentage?: number;
  Width?: number;
  Height?: number;
  AudioChannels?: number;
  HardwareAccelerationType?: string;
  TranscodeReasons?: string[] | string;
}

interface PlayState {
  PositionTicks?: number;
  IsPaused?: boolean;
  IsMuted?: boolean;
  AudioStreamIndex?: number;
  SubtitleStreamIndex?: number;
  MediaSourceId?: string;
  PlayMethod?: string;
  RepeatMode?: string;
  PlaybackOrder?: string;
}

const MAX_PLAY_SECONDS = 24 * 60 * 60;

export function isJellystatPlay(value: unknown): value is JellystatPlay {
  return (
    typeof value === "object" &&
    value !== null &&
    "Id" in value &&
    typeof value.Id === "string" &&
    value.Id !== "" &&
    "ActivityDateInserted" in value &&
    typeof value.ActivityDateInserted === "string"
  );
}

/**
 * Turns one Jellystat play into a session, or returns why it can't be one.
 * Item and user ids are the ones in the file, whether we know them or not.
 */
export function mapJellystatPlay({
  play,
  serverId,
}: {
  play: JellystatPlay;
  serverId: number;
}): { session: NewSession } | { skipped: string } {
  const recordedAt = new Date(play.ActivityDateInserted);
  if (Number.isNaN(recordedAt.getTime())) {
    return { skipped: `Invalid date: ${play.ActivityDateInserted}` };
  }

  const playDuration = Math.round(Number(play.PlaybackDuration));
  // Jellystat can store a negative or month-long duration when a clock jumps
  // or a client never reports that it stopped. One such row outweighs years of
  // real watch time.
  if (!(playDuration > 0 && playDuration < MAX_PLAY_SECONDS)) {
    return { skipped: `Invalid duration: ${play.PlaybackDuration}s` };
  }

  // Jellystat sets the date when a play ends. For the plays it copied from the
  // Playback Reporting plugin it kept the plugin's date, which is the start.
  const durationMs = playDuration * 1000;
  const startTime = play.imported
    ? recordedAt
    : new Date(recordedAt.getTime() - durationMs);
  const endTime = new Date(startTime.getTime() + durationMs);

  const streams = Array.isArray(play.MediaStreams) ? play.MediaStreams : [];
  const videoStream = streams.find((s) => s.Type === "Video");
  const audioStream = streams.find((s) => s.Type === "Audio");

  const playMethod = play.PlayMethod || play.PlayState?.PlayMethod || null;
  const transcoding = play.TranscodingInfo;
  const isTranscoded = playMethod
    ? playMethod !== "DirectPlay" && playMethod !== "DirectStream"
    : Boolean(transcoding);
  const transcodeReasons = Array.isArray(transcoding?.TranscodeReasons)
    ? transcoding.TranscodeReasons
    : ["Unknown"];

  return {
    session: {
      // Copied plays are numbered from 1, so their ids repeat between servers.
      id: play.imported
        ? `jellystat-playback-reporting:${serverId}:${play.Id}`
        : play.Id,
      serverId,
      userId: play.UserId || null,
      itemId: play.EpisodeId || play.NowPlayingItemId || null,
      userName: play.UserName || "Unknown User",
      userServerId: play.UserId || null,
      itemName: play.NowPlayingItemName || null,
      clientName: play.Client,
      deviceName: play.DeviceName,
      deviceId: play.DeviceId,
      applicationVersion: play.ApplicationVersion,
      playMethod,
      playDuration,
      remoteEndPoint: play.RemoteEndPoint,

      // Older Jellystat versions put the episode in both fields.
      seriesId:
        play.EpisodeId && play.EpisodeId !== play.NowPlayingItemId
          ? play.NowPlayingItemId
          : null,
      seriesName: play.SeriesName || null,
      seasonId: play.SeasonId || null,

      positionTicks: play.PlayState?.PositionTicks || null,
      lastActivityDate: endTime,
      startTime,
      endTime,

      audioStreamIndex: play.PlayState?.AudioStreamIndex ?? null,
      subtitleStreamIndex: play.PlayState?.SubtitleStreamIndex ?? null,
      mediaSourceId: play.PlayState?.MediaSourceId || null,
      repeatMode: play.PlayState?.RepeatMode || null,
      playbackOrder: play.PlayState?.PlaybackOrder || null,

      completed: false,
      isPaused: play.IsPaused || play.PlayState?.IsPaused || false,
      isMuted: play.PlayState?.IsMuted || false,
      isActive: true,
      isTranscoded,

      videoCodec: videoStream?.Codec || null,
      audioCodec: audioStream?.Codec || null,
      resolutionWidth: videoStream?.Width || null,
      resolutionHeight: videoStream?.Height || null,
      videoBitRate: videoStream?.BitRate || null,
      audioBitRate: audioStream?.BitRate || null,
      audioChannels: audioStream?.Channels || null,
      audioSampleRate: audioStream?.SampleRate || null,
      videoRangeType: videoStream?.VideoRange || null,

      transcodingWidth: transcoding?.Width ?? null,
      transcodingHeight: transcoding?.Height ?? null,
      transcodingVideoCodec: transcoding?.VideoCodec ?? null,
      transcodingAudioCodec: transcoding?.AudioCodec ?? null,
      transcodingContainer: transcoding?.Container ?? null,
      transcodingIsVideoDirect: transcoding?.IsVideoDirect ?? null,
      transcodingIsAudioDirect: transcoding?.IsAudioDirect ?? null,
      transcodingBitrate: transcoding?.Bitrate ?? null,
      transcodingCompletionPercentage:
        transcoding?.CompletionPercentage ?? null,
      transcodingAudioChannels: transcoding?.AudioChannels ?? null,
      transcodingHardwareAccelerationType:
        transcoding?.HardwareAccelerationType ?? null,
      transcodeReasons: isTranscoded ? transcodeReasons : null,

      rawData: play,
      createdAt: recordedAt,
    },
  };
}

/**
 * The plays inside one record of a backup. Up to Jellystat 1.1.11 a backup is
 * an array with an object of rows per table, from 1.1.12 on it has a row per
 * line. A bare array of plays works too.
 */
export function getJellystatPlays(record: unknown): unknown[] {
  if (typeof record !== "object" || record === null) return [];
  if ("jf_playback_activity" in record) {
    const rows = record.jf_playback_activity;
    return Array.isArray(rows) ? rows : [];
  }
  if ("type" in record && "table" in record) {
    return record.type === "row" &&
      record.table === "jf_playback_activity" &&
      "data" in record
      ? [record.data]
      : [];
  }
  return isJellystatPlay(record) ? [record] : [];
}
