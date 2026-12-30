import {
  db,
  activeSessions,
  items,
  mediaSources,
  servers,
  sessions,
  users,
  serverJobConfigurations,
  type NewActiveSession,
  type NewSession,
  type Server,
} from "@streamystats/database";
import { JellyfinClient } from "../jellyfin/client";
import {
  JellyfinSession,
  TrackedSession,
  ActiveSessionResponse,
} from "../jellyfin/types";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { formatError } from "../utils/format-error";
import { structuredLog as log } from "../utils/structured-log";
import { shouldLog } from "../utils/log-throttle";
import {
  resolveSessionItemId,
  type ResolvedSessionItem,
  type SessionItemLookups,
} from "./session-item-resolver";

// ============================================================================
// Configuration (hardcoded - no per-server customization for interval)
// ============================================================================
const POLL_INTERVAL_MS = 5000; // Hardcoded 5 seconds
const JELLYFIN_TIMEOUT_MS = 10_000; // 10s timeout per server
const JELLYFIN_RETRIES = 1;
const DB_STATEMENT_TIMEOUT_MS = 10_000;
// Jellyfin can leave a playing session out of single /Sessions responses, so a
// play only ends once polls have lacked it for this long.
const MISSING_SESSION_GRACE_MS = 30_000;
// Time between two sightings that counts as watched without further proof
const UNPROVEN_GAP_SECONDS = 15;
// Jellyfin moves the position of a playing session forward by itself, so only
// check-ins show that the player is still there. Same limit as Jellyfin's own
// idle playback check.
const SILENT_PLAYER_LIMIT_MS = 5 * 60_000;
// A session seen again after longer than this, as after downtime, is only the
// same play if its position is about where that play would have been by then.
const UNSEEN_LIMIT_MS = 5 * 60_000;
const SAME_PLAY_TOLERANCE_SECONDS = 60;
// Failed saves are tried again after 10 s, 20 s and so on, for some hours
const MAX_SAVE_ATTEMPTS = 12;
const MAX_SAVE_RETRY_DELAY_MS = 60 * 60_000;
const STOP_TIMEOUT_MS = 5_000;

function setLocalStatementTimeoutSql(ms: number) {
  const safeMs = Math.max(0, Math.floor(ms));
  return sql.raw(`SET LOCAL statement_timeout = ${safeMs}`);
}

// ============================================================================
// Types
// ============================================================================
interface SessionChanges {
  newSessions: JellyfinSession[];
  updatedSessions: JellyfinSession[];
  missingSessions: Array<{ key: string; session: TrackedSession }>;
  endedSessions: Array<{ key: string; session: TrackedSession }>;
}

// ============================================================================
// Session Poller Class
// ============================================================================
class SessionPoller {
  private trackedSessions: Map<string, Map<string, TrackedSession>> = new Map();
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;
  private isTicking = false;
  private currentTick: Promise<void> = Promise.resolve();
  private isStateLoaded = false;
  private consecutiveDbErrors = 0;
  private currentPollIntervalMs = POLL_INTERVAL_MS;
  private lastPollAt: number | null = null;
  private totalPollCount = 0;
  private totalSuccessCount = 0;
  private lastPersistedSessionCounts: Map<number, number> = new Map();
  private pollingEnabledCache: Map<
    number,
    { enabled: boolean; expiresAt: number }
  > = new Map();

  // ============================================================================
  // Public API
  // ============================================================================

  async start(): Promise<void> {
    if (this.isRunning) {
      log("session-poller", { action: "already-running" });
      return;
    }

    log("session-poller", {
      action: "starting",
      intervalMs: POLL_INTERVAL_MS,
      jellyfinTimeoutMs: JELLYFIN_TIMEOUT_MS,
      jellyfinRetries: JELLYFIN_RETRIES,
    });

    this.isRunning = true;

    // Initial tick
    this.currentTick = this.tick();
    await this.currentTick;

    // Schedule subsequent ticks
    this.scheduleNextTick();

    log("session-poller", { action: "started" });
  }

  async stop(): Promise<void> {
    log("session-poller", { action: "stopping" });

    this.isRunning = false;

    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }

    // Every tick stores the running plays, and the next start picks them up from
    // there. Saving them here would split each one that outlives the restart.
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      stopTimer = setTimeout(resolve, STOP_TIMEOUT_MS);
    });
    await Promise.race([this.currentTick, timeout]);
    clearTimeout(stopTimer);
    this.trackedSessions.clear();
    this.lastPersistedSessionCounts.clear();
    this.isStateLoaded = false;
    log("session-poller", { action: "stopped" });
  }

  private scheduleNextTick(delayMs: number = this.currentPollIntervalMs): void {
    if (!this.isRunning) return;
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.timerId = setTimeout(() => {
      this.currentTick = this.tick().catch((err) => {
        log("session-poller", { action: "tick-error", error: formatError(err) });
      });
    }, delayMs);
  }

  getStatus() {
    const now = Date.now();
    return {
      enabled: true, // Always enabled (hardcoded)
      isRunning: this.isRunning,
      intervalMs: this.currentPollIntervalMs,
      consecutiveDbErrors: this.consecutiveDbErrors,
      isDbHealthy: this.consecutiveDbErrors === 0,
      trackedServers: this.trackedSessions.size,
      totalTrackedSessions: this.countTrackedSessions(),
      totalPollCount: this.totalPollCount,
      totalSuccessCount: this.totalSuccessCount,
      successRate:
        this.totalPollCount > 0
          ? Math.round((this.totalSuccessCount / this.totalPollCount) * 100)
          : 100,
      lastPollAgoMs: this.lastPollAt ? now - this.lastPollAt : null,
      healthy: this.isRunning && this.consecutiveDbErrors < 3,
    };
  }

  getActiveSessions(serverId: number): ActiveSessionResponse[] {
    const serverKey = `server_${serverId}`;
    const tracked: Map<string, TrackedSession> =
      this.trackedSessions.get(serverKey) || new Map();
    const active = Array.from(tracked.values()).filter((session) => !session.retrySaveAt);

    return active.map((session) => ({
      sessionKey: session.sessionKey,
      userJellyfinId: session.userJellyfinId,
      userName: session.userName,
      clientName: session.clientName,
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      itemId: session.itemId,
      itemName: session.itemName,
      seriesId: session.seriesId,
      seriesName: session.seriesName,
      seasonId: session.seasonId,
      positionTicks: session.positionTicks,
      runtimeTicks: session.runtimeTicks,
      playDuration: Math.round(session.playDuration),
      startTime: session.startTime,
      lastActivityDate: session.lastActivityDate,
      isPaused: session.isPaused,
      playMethod: session.playMethod,
    }));
  }

  async reloadServerConfig(serverId: number): Promise<void> {
    this.pollingEnabledCache.delete(serverId);
    log("session-poller", { action: "config-reloaded", serverId });
  }

  // ============================================================================
  // Core Loop
  // ============================================================================

  private async tick(): Promise<void> {
    if (this.isTicking) {
      return;
    }
    this.isTicking = true;
    this.totalPollCount++;
    const tickStart = Date.now();

    try {
      // Before anything else, as storing the running plays replaces what is there
      if (!this.isStateLoaded) {
        await this.loadPersistedState();
        this.isStateLoaded = true;
      }

      const allServers = await this.listServers();

      await Promise.allSettled(
        allServers.map(async (server) => {
          if (!this.isRunning) return;

          try {
            if (await this.isServerPollingEnabled(server.id)) {
              await this.pollServer(server);
            } else if (this.trackedSessions.get(`server_${server.id}`)?.size) {
              // Turned off during a play: let it end instead of leaving it open
              await this.processSessions(server, []);
            }
          } catch (err) {
            log("session-poller", {
              action: "server-error",
              serverId: server.id,
              error: formatError(err),
            });
          }
        })
      );

      this.lastPollAt = Date.now();
      this.totalSuccessCount++;

      if (this.consecutiveDbErrors > 0) {
        log("session-poller", {
          action: "db-recovered",
          consecutiveErrors: this.consecutiveDbErrors,
          restoredIntervalMs: POLL_INTERVAL_MS,
        });
      }
      this.consecutiveDbErrors = 0;
      this.currentPollIntervalMs = POLL_INTERVAL_MS;
    } catch (err) {
      this.consecutiveDbErrors++;
      // Exponential backoff: 5s -> 10s -> 20s -> 40s -> 60s max
      this.currentPollIntervalMs = Math.min(
        60_000,
        POLL_INTERVAL_MS * Math.pow(2, Math.min(this.consecutiveDbErrors, 4))
      );

      if (shouldLog("session-poller-tick-failed", 30_000)) {
        log("session-poller", {
          action: "tick-failed",
          error: formatError(err),
          consecutiveErrors: this.consecutiveDbErrors,
          nextPollInMs: this.currentPollIntervalMs,
        });
      }
    } finally {
      this.isTicking = false;
      if (this.isRunning) {
        this.scheduleNextTick(this.currentPollIntervalMs);
      }
    }

    const tickDuration = Date.now() - tickStart;
    if (tickDuration > 2000) {
      log("session-poller", { action: "slow-tick", durationMs: tickDuration });
    }
  }

  private async pollServer(server: Server): Promise<void> {
    const client = JellyfinClient.fromServer(server);
    const currentSessions = await client.getSessions({
      timeoutMs: JELLYFIN_TIMEOUT_MS,
      retries: JELLYFIN_RETRIES,
    });

    await this.processSessions(server, currentSessions);
  }

  // ============================================================================
  // Session Lifecycle
  // ============================================================================

  private async processSessions(
    server: Server,
    currentSessions: JellyfinSession[]
  ): Promise<void> {
    const serverKey = `server_${server.id}`;
    const trackedSessions = this.trackedSessions.get(serverKey) || new Map();

    const filteredSessions = this.filterValidSessions(currentSessions);
    const changes = this.detectSessionChanges({
      currentSessions: filteredSessions,
      trackedSessions,
      now: new Date(),
    });

    // Handle new sessions
    const newTracked = await this.handleNewSessions(server, changes.newSessions);
    const mergedSessions = new Map([...trackedSessions, ...newTracked]);
    for (const { key, session } of changes.missingSessions) {
      mergedSessions.set(key, session);
    }

    // Handle updated sessions
    const updatedSessions = await this.handleUpdatedSessions(
      server,
      changes.updatedSessions,
      mergedSessions
    );

    // Handle ended sessions
    const finalSessions = await this.handleEndedSessions(
      server,
      changes.endedSessions,
      updatedSessions
    );

    this.trackedSessions.set(serverKey, finalSessions);

    // Persist active sessions
    try {
      await this.persistActiveSessions(server.id, finalSessions);
    } catch (err) {
      log("session-poller", { action: "persist-error", serverId: server.id, error: formatError(err) });
    }
  }

  private async handleNewSessions(
    server: Server,
    newSessions: JellyfinSession[]
  ): Promise<Map<string, TrackedSession>> {
    const now = new Date();
    const tracked = new Map<string, TrackedSession>();

    for (const session of newSessions) {
      const sessionKey = this.generateSessionKey(session);
      const item = session.NowPlayingItem;
      if (!item) continue; // Filtered upstream, but safety check
      const playState = session.PlayState || {};
      const transcodingInfo = session.TranscodingInfo;
      const isPaused = playState.IsPaused || false;
      const resolvedItem = await this.resolveNowPlayingItem(server, session);

      const record: TrackedSession = {
        sessionKey,
        userJellyfinId: session.UserId || "",
        userName: session.UserName || "",
        clientName: session.Client,
        deviceId: session.DeviceId,
        deviceName: session.DeviceName,
        itemId: resolvedItem.itemId,
        jellyfinItemId: item.Id,
        itemName: item.Name,
        seriesId: item.SeriesId,
        seriesName: item.SeriesName,
        seasonId: item.SeasonId,
        positionTicks: playState.PositionTicks || 0,
        runtimeTicks: item.RunTimeTicks || 0,
        playDuration: 0,
        startTime: now,
        lastActivityDate: this.parseDate(session.LastActivityDate),
        lastPlaybackCheckIn: this.parseDate(session.LastPlaybackCheckIn),
        lastCheckInSeenAt: session.LastPlaybackCheckIn ? now : undefined,
        lastCheckInPositionTicks: playState.PositionTicks || 0,
        lastUpdateTime: now,
        isPaused,
        playMethod: playState.PlayMethod,
        isMuted: playState.IsMuted,
        volumeLevel: playState.VolumeLevel,
        audioStreamIndex: playState.AudioStreamIndex,
        subtitleStreamIndex: playState.SubtitleStreamIndex,
        mediaSourceId: playState.MediaSourceId,
        repeatMode: playState.RepeatMode,
        playbackOrder: playState.PlaybackOrder,
        remoteEndPoint: session.RemoteEndPoint,
        sessionId: session.Id,
        applicationVersion: session.ApplicationVersion,
        isActive: session.IsActive,
        transcodingAudioCodec: transcodingInfo?.AudioCodec,
        transcodingVideoCodec: transcodingInfo?.VideoCodec,
        transcodingContainer: transcodingInfo?.Container,
        transcodingIsVideoDirect: transcodingInfo?.IsVideoDirect,
        transcodingIsAudioDirect: transcodingInfo?.IsAudioDirect,
        transcodingBitrate: transcodingInfo?.Bitrate,
        transcodingCompletionPercentage: transcodingInfo?.CompletionPercentage,
        transcodingWidth: transcodingInfo?.Width,
        transcodingHeight: transcodingInfo?.Height,
        transcodingAudioChannels: transcodingInfo?.AudioChannels,
        transcodingHardwareAccelerationType: transcodingInfo?.HardwareAccelerationType,
        transcodeReasons: transcodingInfo?.TranscodeReasons,
      };

      log("session", {
        action: "new",
        serverId: server.id,
        user: session.UserName,
        content: item.Name,
        paused: isPaused,
      });

      tracked.set(sessionKey, record);
    }

    return tracked;
  }

  private async handleUpdatedSessions(
    server: Server,
    updatedSessions: JellyfinSession[],
    trackedSessions: Map<string, TrackedSession>
  ): Promise<Map<string, TrackedSession>> {
    const now = new Date();

    for (const session of updatedSessions) {
      const sessionKey = this.generateSessionKey(session);
      const tracked = trackedSessions.get(sessionKey);
      if (!tracked) continue;

      const item = session.NowPlayingItem;
      const playState = session.PlayState || {};
      const currentItemId = item?.Id || "";
      const currentPosition = playState.PositionTicks || 0;

      // Detect item change or position reset (new playback). Compare against the id
      // Jellyfin reports, which differs from the stored item for alternate versions.
      const itemChanged = currentItemId !== (tracked.jellyfinItemId ?? tracked.itemId);
      const positionReset =
        tracked.positionTicks > 600_000_000 &&
        currentPosition < 100_000_000 &&
        tracked.playDuration > 30;

      // Jellyfin 10 keeps one session per device, whoever is signed in on it
      const userChanged =
        Boolean(session.UserId && tracked.userJellyfinId) &&
        session.UserId !== tracked.userJellyfinId;

      const unseenTooLong = this.isDifferentPlayAfterGap({
        tracked,
        positionTicks: currentPosition,
        now,
      });

      if (itemChanged || userChanged || positionReset || unseenTooLong) {
        trackedSessions.delete(sessionKey);
        await this.endPlay({ server, tracked, trackedSessions, now });

        // Start new tracking
        const newTracked = await this.createTrackedSession(server, session, now);
        if (!newTracked) continue;
        log("session", {
          action: "new",
          reason: itemChanged
            ? "item-changed"
            : userChanged
              ? "user-changed"
              : positionReset
                ? "position-reset"
                : "unseen-too-long",
          serverId: server.id,
          user: newTracked.userName,
          content: newTracked.itemName,
        });
        trackedSessions.set(sessionKey, newTracked);
        continue;
      }

      // Update existing session
      const currentPaused = playState.IsPaused || false;
      const lastPlaybackCheckIn =
        this.parseDate(session.LastPlaybackCheckIn) || tracked.lastPlaybackCheckIn;
      // Timed with our own clock, since Jellyfin's may be set differently
      const checkedIn =
        lastPlaybackCheckIn?.getTime() !== tracked.lastPlaybackCheckIn?.getTime();
      const lastCheckInSeenAt = checkedIn ? now : tracked.lastCheckInSeenAt;
      const lastCheckInPositionTicks = checkedIn
        ? currentPosition
        : tracked.lastCheckInPositionTicks;
      const sighted = { ...tracked, lastCheckInSeenAt };
      const updatedDuration = this.calculateDuration({
        tracked: sighted,
        positionTicks: currentPosition,
        now,
      });
      // Without this, a player that is gone would still reach the end of the item
      const positionTicks =
        !currentPaused && this.isPlayerSilent(sighted, now)
          ? (lastCheckInPositionTicks ?? currentPosition)
          : currentPosition;
      const transcodingInfo = session.TranscodingInfo;

      // Log pause/resume when state changes
      if (currentPaused !== tracked.isPaused) {
        log("session", {
          action: currentPaused ? "paused" : "resumed",
          serverId: server.id,
          user: tracked.userName,
          content: tracked.itemName,
          durationSec: Math.round(updatedDuration),
        });
      }

      const updatedRecord: TrackedSession = {
        ...tracked,
        positionTicks,
        isPaused: currentPaused,
        lastActivityDate: this.parseDate(session.LastActivityDate),
        lastUpdateTime: now,
        playDuration: updatedDuration,
        applicationVersion: session.ApplicationVersion || tracked.applicationVersion,
        isActive: session.IsActive ?? tracked.isActive,
        remoteEndPoint: session.RemoteEndPoint || tracked.remoteEndPoint,
        lastPlaybackCheckIn,
        lastCheckInSeenAt,
        lastCheckInPositionTicks,
        missingSince: undefined,
        isMuted: playState.IsMuted ?? tracked.isMuted,
        volumeLevel: playState.VolumeLevel ?? tracked.volumeLevel,
        audioStreamIndex: playState.AudioStreamIndex ?? tracked.audioStreamIndex,
        subtitleStreamIndex: playState.SubtitleStreamIndex ?? tracked.subtitleStreamIndex,
        mediaSourceId: playState.MediaSourceId ?? tracked.mediaSourceId,
        repeatMode: playState.RepeatMode ?? tracked.repeatMode,
        playbackOrder: playState.PlaybackOrder ?? tracked.playbackOrder,
        playMethod: playState.PlayMethod ?? tracked.playMethod,
        transcodingAudioCodec: transcodingInfo?.AudioCodec ?? tracked.transcodingAudioCodec,
        transcodingVideoCodec: transcodingInfo?.VideoCodec ?? tracked.transcodingVideoCodec,
        transcodingContainer: transcodingInfo?.Container ?? tracked.transcodingContainer,
        transcodingIsVideoDirect: transcodingInfo?.IsVideoDirect ?? tracked.transcodingIsVideoDirect,
        transcodingIsAudioDirect: transcodingInfo?.IsAudioDirect ?? tracked.transcodingIsAudioDirect,
        transcodingBitrate: transcodingInfo?.Bitrate ?? tracked.transcodingBitrate,
        transcodingCompletionPercentage:
          transcodingInfo?.CompletionPercentage ?? tracked.transcodingCompletionPercentage,
        transcodingWidth: transcodingInfo?.Width ?? tracked.transcodingWidth,
        transcodingHeight: transcodingInfo?.Height ?? tracked.transcodingHeight,
        transcodingAudioChannels: transcodingInfo?.AudioChannels ?? tracked.transcodingAudioChannels,
        transcodingHardwareAccelerationType:
          transcodingInfo?.HardwareAccelerationType ?? tracked.transcodingHardwareAccelerationType,
        transcodeReasons: transcodingInfo?.TranscodeReasons ?? tracked.transcodeReasons,
      };

      trackedSessions.set(sessionKey, updatedRecord);
    }

    return trackedSessions;
  }

  private async handleEndedSessions(
    server: Server,
    endedSessions: Array<{ key: string; session: TrackedSession }>,
    trackedSessions: Map<string, TrackedSession>
  ): Promise<Map<string, TrackedSession>> {
    const now = new Date();

    for (const { key, session: tracked } of endedSessions) {
      trackedSessions.delete(key);
      await this.endPlay({ server, tracked, trackedSessions, now });
    }

    return trackedSessions;
  }

  /** Saves a play that ended, or keeps it in trackedSessions to try again later. */
  private async endPlay({
    server,
    tracked,
    trackedSessions,
    now,
  }: {
    server: Server;
    tracked: TrackedSession;
    trackedSessions: Map<string, TrackedSession>;
    now: Date;
  }): Promise<void> {
    const endTime = this.getEndTime(tracked, now);
    const finalDuration = this.getFinalDuration(tracked, endTime);
    if (finalDuration <= 1) return;

    const percentComplete = this.getPercentComplete(tracked);
    const completed = percentComplete > 90;

    if (!tracked.failedSaves) {
      log("session", {
        action: "ended",
        serverId: server.id,
        user: tracked.userName,
        content: tracked.itemName,
        durationSec: finalDuration,
        progressPct: Math.round(percentComplete * 10) / 10,
        completed,
      });
    }

    const isSaved = await this.savePlaybackRecord(
      server,
      tracked,
      finalDuration,
      percentComplete,
      completed,
      endTime
    );
    if (isSaved) return;

    const failedSaves = (tracked.failedSaves ?? 0) + 1;
    if (failedSaves >= MAX_SAVE_ATTEMPTS) {
      log("session", {
        action: "save-abandoned",
        serverId: server.id,
        user: tracked.userName,
        item: tracked.itemName,
        attempts: failedSaves,
      });
      return;
    }

    // Under a key of its own, as the device may already be playing something else
    const retryKey = `ended:${tracked.startTime.toISOString()}:${tracked.sessionKey}`;
    const retryDelayMs = Math.min(
      POLL_INTERVAL_MS * 2 ** failedSaves,
      MAX_SAVE_RETRY_DELAY_MS
    );
    trackedSessions.set(retryKey, {
      ...tracked,
      failedSaves,
      retrySaveAt: new Date(now.getTime() + retryDelayMs),
    });
  }

  private async createTrackedSession(
    server: Server,
    session: JellyfinSession,
    now: Date
  ): Promise<TrackedSession | null> {
    const item = session.NowPlayingItem;
    if (!item) return null; // Safety check
    const playState = session.PlayState || {};
    const transcodingInfo = session.TranscodingInfo;
    const resolvedItem = await this.resolveNowPlayingItem(server, session);

    return {
      sessionKey: this.generateSessionKey(session),
      userJellyfinId: session.UserId || "",
      userName: session.UserName || "",
      clientName: session.Client,
      deviceId: session.DeviceId,
      deviceName: session.DeviceName,
      itemId: resolvedItem.itemId,
      jellyfinItemId: item.Id,
      itemName: item.Name,
      seriesId: item.SeriesId,
      seriesName: item.SeriesName,
      seasonId: item.SeasonId,
      runtimeTicks: item.RunTimeTicks || 0,
      positionTicks: playState.PositionTicks || 0,
      isPaused: playState.IsPaused || false,
      startTime: now,
      lastUpdateTime: now,
      lastActivityDate: this.parseDate(session.LastActivityDate),
      lastPlaybackCheckIn: this.parseDate(session.LastPlaybackCheckIn),
      lastCheckInSeenAt: session.LastPlaybackCheckIn ? now : undefined,
      lastCheckInPositionTicks: playState.PositionTicks || 0,
      playDuration: 0,
      sessionId: session.Id,
      applicationVersion: session.ApplicationVersion,
      isActive: session.IsActive,
      remoteEndPoint: session.RemoteEndPoint,
      isMuted: playState.IsMuted,
      volumeLevel: playState.VolumeLevel,
      audioStreamIndex: playState.AudioStreamIndex,
      subtitleStreamIndex: playState.SubtitleStreamIndex,
      mediaSourceId: playState.MediaSourceId,
      repeatMode: playState.RepeatMode,
      playbackOrder: playState.PlaybackOrder,
      playMethod: playState.PlayMethod,
      transcodingAudioCodec: transcodingInfo?.AudioCodec,
      transcodingVideoCodec: transcodingInfo?.VideoCodec,
      transcodingContainer: transcodingInfo?.Container,
      transcodingIsVideoDirect: transcodingInfo?.IsVideoDirect,
      transcodingIsAudioDirect: transcodingInfo?.IsAudioDirect,
      transcodingBitrate: transcodingInfo?.Bitrate,
      transcodingCompletionPercentage: transcodingInfo?.CompletionPercentage,
      transcodingWidth: transcodingInfo?.Width,
      transcodingHeight: transcodingInfo?.Height,
      transcodingAudioChannels: transcodingInfo?.AudioChannels,
      transcodingHardwareAccelerationType: transcodingInfo?.HardwareAccelerationType,
      transcodeReasons: transcodingInfo?.TranscodeReasons,
    };
  }

  /**
   * Alternate versions (movies on every Jellyfin release, episodes since 12)
   * are hidden items whose ids never appear in library listings; map them to
   * the listed item so the playback record satisfies the items foreign key.
   */
  private async resolveNowPlayingItem(
    server: Server,
    session: JellyfinSession
  ): Promise<ResolvedSessionItem> {
    const item = session.NowPlayingItem;
    if (!item) return { itemId: "", resolvedVia: "unresolved" };

    const lookups: SessionItemLookups = {
      itemExists: async (itemId) => {
        const rows = await db
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.id, itemId), eq(items.serverId, server.id)))
          .limit(1);
        return rows.length > 0;
      },
      itemIdForMediaSource: async (mediaSourceId) => {
        const rows = await db
          .select({ itemId: mediaSources.itemId })
          .from(mediaSources)
          .where(
            and(eq(mediaSources.id, mediaSourceId), eq(mediaSources.serverId, server.id))
          )
          .limit(1);
        return rows[0]?.itemId ?? null;
      },
      fetchMediaSourceIds: async (itemId) => {
        try {
          const client = JellyfinClient.fromServer(server);
          return await client.getItemMediaSourceIds(itemId, session.UserId);
        } catch (err) {
          log("session", {
            action: "version-lookup-failed",
            serverId: server.id,
            itemId,
            error: formatError(err),
          });
          return [];
        }
      },
    };

    const resolved = await resolveSessionItemId({
      nowPlayingItemId: item.Id,
      mediaSourceId: session.PlayState?.MediaSourceId,
      lookups,
    });

    if (resolved.resolvedVia !== "item") {
      log("session", {
        action: resolved.resolvedVia === "unresolved" ? "item-unresolved" : "item-resolved",
        serverId: server.id,
        user: session.UserName,
        content: item.Name,
        nowPlayingItemId: item.Id,
        itemId: resolved.itemId,
        via: resolved.resolvedVia,
      });
    }

    return resolved;
  }

  // ============================================================================
  // Database Operations
  // ============================================================================

  private async savePlaybackRecord(
    server: Server,
    tracked: TrackedSession,
    finalDuration: number,
    percentComplete: number,
    completed: boolean,
    endTime: Date
  ): Promise<boolean> {
    try {
      await db.transaction(async (tx) => {
        // A merge may outlast the save timeout. Wait for it before starting the
        // timer, and keep the shared lock until this playback record commits.
        await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(582, ${server.id})`);
        await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));

        const user = await tx
          .select()
          .from(users)
          .where(eq(users.id, tracked.userJellyfinId))
          .limit(1);

        const itemExists = async (itemId: string): Promise<boolean> => {
          const rows = await tx
            .select({ id: items.id })
            .from(items)
            .where(and(eq(items.id, itemId), eq(items.serverId, server.id)))
            .limit(1);
          return rows.length > 0;
        };

        let validItemId =
          tracked.itemId && (await itemExists(tracked.itemId))
            ? tracked.itemId
            : null;
        const originalItemId = tracked.jellyfinItemId ?? tracked.itemId;
        if (!validItemId && originalItemId) {
          // Sync may have added the item or its version mapping during playback.
          // Use local lookups to avoid Jellyfin I/O inside the transaction.
          const resolved = await resolveSessionItemId({
            nowPlayingItemId: originalItemId,
            mediaSourceId: tracked.mediaSourceId,
            lookups: {
              itemExists,
              itemIdForMediaSource: async (mediaSourceId) => {
                const rows = await tx
                  .select({ itemId: mediaSources.itemId })
                  .from(mediaSources)
                  .where(
                    and(
                      eq(mediaSources.id, mediaSourceId),
                      eq(mediaSources.serverId, server.id)
                    )
                  )
                  .limit(1);
                return rows[0]?.itemId ?? null;
              },
              fetchMediaSourceIds: async () => [],
            },
          });
          validItemId = resolved.itemId;
        }

        const stableId = tracked.sessionId
          ? `sid:${server.id}:${tracked.sessionId}:${tracked.startTime.toISOString()}`
          : `trk:${server.id}:${tracked.sessionKey}:${tracked.startTime.toISOString()}`;

        const playbackRecord: NewSession = {
          id: stableId,
          serverId: server.id,
          userId: user.length > 0 ? user[0].id : null,
          itemId: validItemId,
          userName: tracked.userName,
          userServerId: tracked.userJellyfinId,
          deviceId: tracked.deviceId,
          deviceName: tracked.deviceName,
          clientName: tracked.clientName,
          applicationVersion: tracked.applicationVersion,
          remoteEndPoint: tracked.remoteEndPoint,
          itemName: tracked.itemName,
          seriesId: tracked.seriesId,
          seriesName: tracked.seriesName,
          seasonId: tracked.seasonId,
          playDuration: finalDuration,
          startTime: tracked.startTime,
          endTime,
          lastActivityDate: tracked.lastActivityDate,
          lastPlaybackCheckIn: tracked.lastPlaybackCheckIn,
          runtimeTicks: tracked.runtimeTicks,
          positionTicks: tracked.positionTicks,
          percentComplete,
          completed,
          isPaused: tracked.isPaused,
          isMuted: tracked.isMuted || false,
          isActive: tracked.isActive || false,
          volumeLevel: tracked.volumeLevel,
          audioStreamIndex: tracked.audioStreamIndex,
          subtitleStreamIndex: tracked.subtitleStreamIndex,
          playMethod: tracked.playMethod,
          isTranscoded:
            tracked.playMethod !== "DirectPlay" &&
            tracked.playMethod !== "DirectStream",
          mediaSourceId: tracked.mediaSourceId,
          repeatMode: tracked.repeatMode,
          playbackOrder: tracked.playbackOrder,
          transcodingAudioCodec: tracked.transcodingAudioCodec,
          transcodingVideoCodec: tracked.transcodingVideoCodec,
          transcodingContainer: tracked.transcodingContainer,
          transcodingIsVideoDirect: tracked.transcodingIsVideoDirect,
          transcodingIsAudioDirect: tracked.transcodingIsAudioDirect,
          transcodingBitrate: tracked.transcodingBitrate,
          transcodingCompletionPercentage: tracked.transcodingCompletionPercentage,
          transcodingWidth: tracked.transcodingWidth,
          transcodingHeight: tracked.transcodingHeight,
          transcodingAudioChannels: tracked.transcodingAudioChannels,
          transcodingHardwareAccelerationType: tracked.transcodingHardwareAccelerationType,
          transcodeReasons: tracked.transcodeReasons,
          rawData: {
            sessionKey: tracked.sessionKey,
            transcodeReasons: tracked.transcodeReasons,
            nowPlayingItemId: tracked.jellyfinItemId ?? tracked.itemId ?? null,
          },
        };

        const result = await tx
          .insert(sessions)
          .values(playbackRecord)
          .onConflictDoNothing()
          .returning({ id: sessions.id });

        if (result.length > 0) {
          log("session", { action: "saved", serverId: server.id, user: tracked.userName });
        }
      });
      return true;
    } catch (err) {
      log("session", {
        action: "save-error",
        serverId: server.id,
        sessionKey: tracked.sessionKey,
        user: tracked.userName,
        item: tracked.itemName,
        durationSec: finalDuration,
        attempt: (tracked.failedSaves ?? 0) + 1,
        error: formatError(err),
      });
      return false;
    }
  }

  private async persistActiveSessions(
    serverId: number,
    sessionsMap: Map<string, TrackedSession>
  ): Promise<void> {
    const prevCount = this.lastPersistedSessionCounts.get(serverId) ?? -1;
    if (sessionsMap.size === 0 && prevCount === 0) {
      // Both previous and current active session counts are 0; skip DB transaction
      return;
    }

    const now = new Date();
    const rows: NewActiveSession[] = Array.from(sessionsMap).map(([key, s]) => ({
      serverId,
      sessionKey: key,
      payload: this.serializeTrackedSession(s),
      lastSeenAt: now,
      updatedAt: now,
    }));

    await db.transaction(async (tx) => {
      await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));

      if (rows.length > 0) {
        await tx
          .insert(activeSessions)
          .values(rows)
          .onConflictDoUpdate({
            target: [activeSessions.serverId, activeSessions.sessionKey],
            set: {
              payload: sql`excluded.payload`,
              lastSeenAt: sql`excluded.last_seen_at`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }

      const keys = rows.map((r) => r.sessionKey);
      if (keys.length === 0) {
        await tx.delete(activeSessions).where(eq(activeSessions.serverId, serverId));
      } else {
        await tx
          .delete(activeSessions)
          .where(
            and(eq(activeSessions.serverId, serverId), notInArray(activeSessions.sessionKey, keys))
          );
      }
    });

    this.lastPersistedSessionCounts.set(serverId, rows.length);
  }

  private async loadPersistedState(): Promise<void> {
    const active = await db.transaction(async (tx) => {
      await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));
      return await tx.select().from(activeSessions);
    });

    for (const row of active) {
      const serverKey = `server_${row.serverId}`;
      const map = this.trackedSessions.get(serverKey) ?? new Map<string, TrackedSession>();
      const tracked = this.deserializeTrackedSession(row.payload);
      if (!tracked) continue;
      map.set(row.sessionKey, tracked);
      this.trackedSessions.set(serverKey, map);
    }

    if (active.length > 0) {
      log("session-poller", {
        action: "loaded-sessions",
        count: active.length,
        servers: new Set(active.map((r) => r.serverId)).size,
      });
    }
  }

  private async listServers(): Promise<Server[]> {
    return await db.transaction(async (tx) => {
      await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));
      return await tx.select().from(servers);
    });
  }

  private async isServerPollingEnabled(serverId: number): Promise<boolean> {
    const cached = this.pollingEnabledCache.get(serverId);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.enabled;
    }

    const configs = await db
      .select({ enabled: serverJobConfigurations.enabled })
      .from(serverJobConfigurations)
      .where(
        and(
          eq(serverJobConfigurations.serverId, serverId),
          eq(serverJobConfigurations.jobKey, "session-polling")
        )
      )
      .limit(1);

    // Default to enabled if no config exists
    const enabled = configs.length === 0 || configs[0].enabled;
    this.pollingEnabledCache.set(serverId, {
      enabled,
      expiresAt: now + 60_000,
    });
    return enabled;
  }

  // ============================================================================
  // Utilities
  // ============================================================================

  private countTrackedSessions(): number {
    let total = 0;
    for (const m of this.trackedSessions.values()) {
      for (const session of m.values()) {
        if (!session.retrySaveAt) total++;
      }
    }
    return total;
  }

  private generateSessionKey(session: JellyfinSession): string {
    const sid = session.Id ?? "";
    if (sid) return `sid:${sid}`;

    const userId = session.UserId || "";
    const deviceId = session.DeviceId || "";
    const item = session.NowPlayingItem;
    const itemId = item?.Id || "";
    const seriesId = item?.SeriesId || "";

    return `${userId}|${deviceId}|${seriesId}|${itemId}`;
  }

  private filterValidSessions(sessions: JellyfinSession[]): JellyfinSession[] {
    return sessions.filter((session) => {
      const item = session.NowPlayingItem;
      if (!item) return false;

      const itemType = item.Type;
      const providerIds = item.ProviderIds || {};

      return itemType !== "Trailer" && !("prerolls.video" in providerIds);
    });
  }

  private detectSessionChanges({
    currentSessions,
    trackedSessions,
    now,
  }: {
    currentSessions: JellyfinSession[];
    trackedSessions: Map<string, TrackedSession>;
    now: Date;
  }): SessionChanges {
    const currentMap = new Map<string, JellyfinSession>();
    const newSessions: JellyfinSession[] = [];
    const updatedSessions: JellyfinSession[] = [];

    for (const session of currentSessions) {
      const key = this.generateSessionKey(session);
      currentMap.set(key, session);
      if (trackedSessions.has(key)) updatedSessions.push(session);
      else newSessions.push(session);
    }

    const missingSessions: SessionChanges["missingSessions"] = [];
    const endedSessions: SessionChanges["endedSessions"] = [];
    for (const [key, session] of trackedSessions.entries()) {
      if (currentMap.has(key)) continue;
      if (session.retrySaveAt) {
        if (now >= session.retrySaveAt) endedSessions.push({ key, session });
        continue;
      }
      // Counted from the first poll that lacked it rather than from when it was
      // last seen, since failed polls in between say nothing about the session
      const missingSince = session.missingSince ?? now;
      if (now.getTime() - missingSince.getTime() >= MISSING_SESSION_GRACE_MS) {
        endedSessions.push({ key, session });
      } else {
        missingSessions.push({ key, session: { ...session, missingSince } });
      }
    }

    return { newSessions, updatedSessions, missingSessions, endedSessions };
  }

  /** Play time up to now, for a session that is seen again at positionTicks. */
  calculateDuration({
    tracked,
    positionTicks,
    now,
  }: {
    tracked: TrackedSession;
    positionTicks: number;
    now: Date;
  }): number {
    if (tracked.isPaused || this.isPlayerSilent(tracked, now)) {
      return tracked.playDuration;
    }

    const elapsedSeconds = Math.max(
      0,
      (now.getTime() - tracked.lastUpdateTime.getTime()) / 1000
    );
    if (elapsedSeconds <= UNPROVEN_GAP_SECONDS) {
      return tracked.playDuration + elapsedSeconds;
    }

    // A longer gap was watched as far as the position moved on during it. If it
    // did not, the play was stopped and resumed.
    const advancedSeconds = (positionTicks - tracked.positionTicks) / 10_000_000;
    return (
      tracked.playDuration +
      Math.max(UNPROVEN_GAP_SECONDS, Math.min(elapsedSeconds, advancedSeconds))
    );
  }

  private isDifferentPlayAfterGap({
    tracked,
    positionTicks,
    now,
  }: {
    tracked: TrackedSession;
    positionTicks: number;
    now: Date;
  }): boolean {
    const unseenMs = now.getTime() - tracked.lastUpdateTime.getTime();
    if (unseenMs <= UNSEEN_LIMIT_MS) return false;

    const advancedSeconds = (positionTicks - tracked.positionTicks) / 10_000_000;
    const expectedSeconds = tracked.isPaused ? 0 : unseenMs / 1000;
    return Math.abs(advancedSeconds - expectedSeconds) > SAME_PLAY_TOLERANCE_SECONDS;
  }

  /** Play time in whole seconds, as it is saved, for a play that ended at now. */
  getFinalDuration(tracked: TrackedSession, now: Date): number {
    let finalDuration = tracked.playDuration;
    if (!tracked.isPaused && !this.isPlayerSilent(tracked, now)) {
      const timeDiff = (now.getTime() - tracked.lastUpdateTime.getTime()) / 1000;
      const clampedTimeDiff = Math.min(
        Math.max(0, timeDiff),
        UNPROVEN_GAP_SECONDS
      );
      finalDuration += clampedTimeDiff;
    }
    return Math.round(finalDuration);
  }

  private isPlayerSilent(tracked: TrackedSession, now: Date): boolean {
    // Without check-ins there is nothing to go by, so the play keeps counting
    if (!tracked.lastCheckInSeenAt) return false;
    return now.getTime() - tracked.lastCheckInSeenAt.getTime() > SILENT_PLAYER_LIMIT_MS;
  }

  /**
   * When a play ended: one poll after it was last seen, as it may have been
   * missing for a while since, or when its player was given up on.
   */
  private getEndTime(tracked: TrackedSession, now: Date): Date {
    let endMs = Math.min(
      now.getTime(),
      tracked.lastUpdateTime.getTime() + POLL_INTERVAL_MS
    );
    if (!tracked.isPaused && tracked.lastCheckInSeenAt) {
      endMs = Math.min(
        endMs,
        tracked.lastCheckInSeenAt.getTime() + SILENT_PLAYER_LIMIT_MS
      );
    }
    return new Date(endMs);
  }

  private getPercentComplete(tracked: TrackedSession): number {
    return tracked.runtimeTicks > 0
      ? (tracked.positionTicks / tracked.runtimeTicks) * 100
      : 0;
  }

  private parseDate(dateStr?: string): Date | undefined {
    if (!dateStr) return undefined;
    try {
      return new Date(dateStr);
    } catch {
      return undefined;
    }
  }

  private serializeTrackedSession(session: TrackedSession): Record<string, unknown> {
    const toIso = (d: Date | undefined) => (d ? d.toISOString() : null);
    return {
      ...session,
      startTime: toIso(session.startTime),
      lastActivityDate: toIso(session.lastActivityDate),
      lastPlaybackCheckIn: toIso(session.lastPlaybackCheckIn),
      lastCheckInSeenAt: toIso(session.lastCheckInSeenAt),
      lastUpdateTime: toIso(session.lastUpdateTime),
      missingSince: null,
      retrySaveAt: toIso(session.retrySaveAt),
    };
  }

  private deserializeTrackedSession(payload: unknown): TrackedSession | null {
    if (!payload || typeof payload !== "object") return null;
    const obj = payload as Record<string, unknown>;

    const parseDate = (v: unknown): Date | undefined => {
      if (!v) return undefined;
      if (v instanceof Date) return v;
      if (typeof v === "string") {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? undefined : d;
      }
      return undefined;
    };

    const startTime = parseDate(obj.startTime);
    if (!startTime) return null;

    const lastPlaybackCheckIn = parseDate(obj.lastPlaybackCheckIn);
    const lastUpdateTime = parseDate(obj.lastUpdateTime) ?? startTime;

    return {
      ...(obj as unknown as TrackedSession),
      startTime,
      lastActivityDate: parseDate(obj.lastActivityDate),
      lastPlaybackCheckIn,
      // Not stored by versions before it existed
      lastCheckInSeenAt:
        parseDate(obj.lastCheckInSeenAt) ??
        (lastPlaybackCheckIn ? lastUpdateTime : undefined),
      lastUpdateTime,
      missingSince: undefined,
      retrySaveAt: parseDate(obj.retrySaveAt),
    };
  }
}

// ============================================================================
// Singleton Export (survives HMR)
// ============================================================================
const GLOBAL_KEY = "__streamystats_session_poller__";

function getOrCreateSessionPoller(): SessionPoller {
  const global = globalThis as unknown as Record<string, SessionPoller | undefined>;

  if (!global[GLOBAL_KEY]) {
    global[GLOBAL_KEY] = new SessionPoller();
  }

  return global[GLOBAL_KEY];
}

export const sessionPoller = getOrCreateSessionPoller();
export { SessionPoller };
