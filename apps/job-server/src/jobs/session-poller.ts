import {
  db,
  activeSessions,
  servers,
  sessions,
  users,
  serverJobConfigurations,
  webhooks,
  type NewActiveSession,
  type NewSession,
  type Server,
  type Webhook,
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
import {
  WEBHOOK_DELIVERY_JOB_NAME,
  type WebhookDeliveryJobData,
} from "./webhook-worker";
import { getJobQueue } from "./queue";

// ============================================================================
// Configuration (hardcoded - no per-server customization for interval)
// ============================================================================
const POLL_INTERVAL_MS = 5000; // Hardcoded 5 seconds
const JELLYFIN_TIMEOUT_MS = 60_000; // 60s timeout for slow Jellyfin servers
const JELLYFIN_RETRIES = 3;
const DB_STATEMENT_TIMEOUT_MS = 10_000;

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
  endedSessions: Array<{ key: string; session: TrackedSession }>;
}

// ============================================================================
// Session Poller Class
// ============================================================================
class SessionPoller {
  private trackedSessions: Map<string, Map<string, TrackedSession>> = new Map();
  private timerId: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private lastPollAt: number | null = null;
  private totalPollCount = 0;
  private totalSuccessCount = 0;
  private webhookCache: Map<number, { webhooks: Webhook[]; loadedAt: number }> =
    new Map();
  private static readonly WEBHOOK_CACHE_TTL_MS = 30_000;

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

    await this.loadPersistedState();
    this.isRunning = true;

    // Initial tick
    await this.tick();

    // Start interval
    this.timerId = setInterval(() => {
      void this.tick().catch((err) => {
        log("session-poller", { action: "tick-error", error: formatError(err) });
      });
    }, POLL_INTERVAL_MS);

    log("session-poller", { action: "started" });
  }

  async stop(): Promise<void> {
    log("session-poller", { action: "stopping" });

    this.isRunning = false;

    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }

    await this.flushSessions();
    log("session-poller", { action: "stopped" });
  }

  getStatus() {
    const now = Date.now();
    return {
      enabled: true, // Always enabled (hardcoded)
      isRunning: this.isRunning,
      intervalMs: POLL_INTERVAL_MS,
      trackedServers: this.trackedSessions.size,
      totalTrackedSessions: this.countTrackedSessions(),
      totalPollCount: this.totalPollCount,
      totalSuccessCount: this.totalSuccessCount,
      successRate:
        this.totalPollCount > 0
          ? Math.round((this.totalSuccessCount / this.totalPollCount) * 100)
          : 100,
      lastPollAgoMs: this.lastPollAt ? now - this.lastPollAt : null,
      healthy: this.isRunning,
    };
  }

  getActiveSessions(serverId: number): ActiveSessionResponse[] {
    const serverKey = `server_${serverId}`;
    const tracked = this.trackedSessions.get(serverKey) || new Map();

    return Array.from(tracked.values()).map((session) => ({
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
      playDuration: session.playDuration,
      startTime: session.startTime,
      lastActivityDate: session.lastActivityDate,
      isPaused: session.isPaused,
      playMethod: session.playMethod,
    }));
  }

  async reloadServerConfig(serverId: number): Promise<void> {
    // Only enable/disable is configurable now, no interval changes
    log("session-poller", { action: "config-reloaded", serverId });
  }

  // ============================================================================
  // Core Loop
  // ============================================================================

  private async tick(): Promise<void> {
    this.totalPollCount++;
    const tickStart = Date.now();

    try {
      const allServers = await this.listServers();

      for (const server of allServers) {
        if (!(await this.isServerPollingEnabled(server.id))) continue;

        try {
          await this.pollServer(server);
        } catch (err) {
          log("session-poller", { action: "server-error", serverId: server.id, error: formatError(err) });
          // Continue to next server - will retry in 5s
        }
      }

      this.lastPollAt = Date.now();
      this.totalSuccessCount++;
    } catch (err) {
      log("session-poller", { action: "tick-failed", error: formatError(err) });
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
    const changes = this.detectSessionChanges(filteredSessions, trackedSessions);

    // Handle new sessions
    const newTracked = this.handleNewSessions(server, changes.newSessions);
    const mergedSessions = new Map([...trackedSessions, ...newTracked]);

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

  private handleNewSessions(
    server: Server,
    newSessions: JellyfinSession[]
  ): Map<string, TrackedSession> {
    const now = new Date();
    const tracked = new Map<string, TrackedSession>();

    for (const session of newSessions) {
      const sessionKey = this.generateSessionKey(session);
      const item = session.NowPlayingItem;
      if (!item) continue; // Filtered upstream, but safety check
      const playState = session.PlayState || {};
      const transcodingInfo = session.TranscodingInfo;
      const isPaused = playState.IsPaused || false;

      const record: TrackedSession = {
        sessionKey,
        userJellyfinId: session.UserId || "",
        userName: session.UserName || "",
        clientName: session.Client,
        deviceId: session.DeviceId,
        deviceName: session.DeviceName,
        itemId: item.Id,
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

      // Detect item change or position reset (new playback)
      const itemChanged = currentItemId !== tracked.itemId;
      const positionReset =
        tracked.positionTicks > 600_000_000 &&
        currentPosition < 100_000_000 &&
        tracked.playDuration > 30;

      if (itemChanged || positionReset) {
        // End current session
        const finalDuration = this.getFinalDuration(tracked, now);

        if (finalDuration > 1) {
          const percentComplete = this.getPercentComplete(tracked);
          await this.savePlaybackRecord(
            server,
            tracked,
            finalDuration,
            percentComplete,
            percentComplete > 90
          );
        }

        // Start new tracking
        const newTracked = this.createTrackedSession(session, now);
        if (!newTracked) continue;
        log("session", {
          action: "new",
          reason: itemChanged ? "item-changed" : "position-reset",
          serverId: server.id,
          user: newTracked.userName,
          content: newTracked.itemName,
        });
        trackedSessions.set(sessionKey, newTracked);
        continue;
      }

      // Update existing session
      const currentPaused = playState.IsPaused || false;
      const updatedDuration = this.calculateDuration(tracked, currentPaused);
      const transcodingInfo = session.TranscodingInfo;

      // Log pause/resume when state changes
      if (currentPaused !== tracked.isPaused) {
        log("session", {
          action: currentPaused ? "paused" : "resumed",
          serverId: server.id,
          user: tracked.userName,
          content: tracked.itemName,
          durationSec: updatedDuration,
        });
      }

      const updatedRecord: TrackedSession = {
        ...tracked,
        positionTicks: currentPosition,
        isPaused: currentPaused,
        lastActivityDate: this.parseDate(session.LastActivityDate),
        lastUpdateTime: now,
        playDuration: updatedDuration,
        applicationVersion: session.ApplicationVersion || tracked.applicationVersion,
        isActive: session.IsActive ?? tracked.isActive,
        remoteEndPoint: session.RemoteEndPoint || tracked.remoteEndPoint,
        lastPlaybackCheckIn:
          this.parseDate(session.LastPlaybackCheckIn) || tracked.lastPlaybackCheckIn,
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

      const pct = this.getPercentComplete(updatedRecord);
      await this.evaluateWebhooks(server, updatedRecord, pct);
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
      const finalDuration = this.getFinalDuration(tracked, now);

      if (finalDuration > 1) {
        const percentComplete = this.getPercentComplete(tracked);
        const completed = percentComplete > 90;

        log("session", {
          action: "ended",
          serverId: server.id,
          user: tracked.userName,
          content: tracked.itemName,
          durationSec: finalDuration,
          progressPct: Math.round(percentComplete * 10) / 10,
          completed,
        });

        await this.savePlaybackRecord(
          server,
          tracked,
          finalDuration,
          percentComplete,
          completed
        );
      }

      trackedSessions.delete(key);
    }

    return trackedSessions;
  }

  private createTrackedSession(session: JellyfinSession, now: Date): TrackedSession | null {
    const item = session.NowPlayingItem;
    if (!item) return null; // Safety check
    const playState = session.PlayState || {};
    const transcodingInfo = session.TranscodingInfo;

    return {
      sessionKey: this.generateSessionKey(session),
      userJellyfinId: session.UserId || "",
      userName: session.UserName || "",
      clientName: session.Client,
      deviceId: session.DeviceId,
      deviceName: session.DeviceName,
      itemId: item.Id,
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

  // ============================================================================
  // Database Operations
  // ============================================================================

  private async savePlaybackRecord(
    server: Server,
    tracked: TrackedSession,
    finalDuration: number,
    percentComplete: number,
    completed: boolean
  ): Promise<void> {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));

        const user = await tx
          .select()
          .from(users)
          .where(eq(users.id, tracked.userJellyfinId))
          .limit(1);

        const stableId = tracked.sessionId
          ? `sid:${server.id}:${tracked.sessionId}:${tracked.startTime.toISOString()}`
          : `trk:${server.id}:${tracked.sessionKey}:${tracked.startTime.toISOString()}`;

        const playbackRecord: NewSession = {
          id: stableId,
          serverId: server.id,
          userId: user.length > 0 ? user[0].id : null,
          itemId: tracked.itemId,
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
          endTime: new Date(),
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
    } catch (err) {
      // Log comprehensive error - NO RETRY
      log("session", {
        action: "save-error",
        serverId: server.id,
        sessionKey: tracked.sessionKey,
        user: tracked.userName,
        item: tracked.itemName,
        durationSec: finalDuration,
        error: formatError(err),
      });
    }
  }

  private async persistActiveSessions(
    serverId: number,
    sessionsMap: Map<string, TrackedSession>
  ): Promise<void> {
    const now = new Date();
    const rows: NewActiveSession[] = Array.from(sessionsMap.values()).map((s) => ({
      serverId,
      sessionKey: s.sessionKey,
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
  }

  private async loadPersistedState(): Promise<void> {
    try {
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
    } catch (err) {
      log("session-poller", { action: "load-state-error", error: formatError(err) });
    }
  }

  private async flushSessions(): Promise<void> {
    try {
      const serversList = await this.listServers();
      const byId = new Map<number, Server>();
      for (const s of serversList) byId.set(s.id, s);

      for (const [serverKey, sessionsMap] of this.trackedSessions.entries()) {
        const id = Number(serverKey.replace("server_", ""));
        const server = byId.get(id);
        if (!server) continue;

        for (const session of sessionsMap.values()) {
          const finalDuration = this.getFinalDuration(session, new Date());
          if (finalDuration <= 1) continue;

          const percentComplete = this.getPercentComplete(session);
          await this.savePlaybackRecord(
            server,
            session,
            finalDuration,
            percentComplete,
            percentComplete > 90
          );
        }
      }

      await db.transaction(async (tx) => {
        await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));
        await tx.delete(activeSessions);
      });
      this.trackedSessions.clear();
    } catch (err) {
      log("session-poller", { action: "flush-error", error: formatError(err) });
    }
  }

  private async listServers(): Promise<Server[]> {
    return await db.transaction(async (tx) => {
      await tx.execute(setLocalStatementTimeoutSql(DB_STATEMENT_TIMEOUT_MS));
      return await tx.select().from(servers);
    });
  }

  private async isServerPollingEnabled(serverId: number): Promise<boolean> {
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
    return configs.length === 0 || configs[0].enabled;
  }

  // ============================================================================
  // Webhooks
  // ============================================================================

  private async getWebhooksForServer(serverId: number): Promise<Webhook[]> {
    const cached = this.webhookCache.get(serverId);
    if (cached && Date.now() - cached.loadedAt < SessionPoller.WEBHOOK_CACHE_TTL_MS) {
      return cached.webhooks;
    }

    const result = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.serverId, serverId), eq(webhooks.enabled, true)));

    this.webhookCache.set(serverId, { webhooks: result, loadedAt: Date.now() });
    return result;
  }

  invalidateWebhookCache(serverId: number): void {
    this.webhookCache.delete(serverId);
  }

  private async evaluateWebhooks(
    server: Server,
    tracked: TrackedSession,
    percentComplete: number
  ): Promise<void> {
    try {
      const serverWebhooks = await this.getWebhooksForServer(server.id);
      if (serverWebhooks.length === 0) return;

      if (!tracked.firedWebhookIds) {
        tracked.firedWebhookIds = new Set();
      }

      for (const webhook of serverWebhooks) {
        if (tracked.firedWebhookIds.has(webhook.id)) continue;

        if (webhook.triggerType === "playback_progress") {
          const conditions = webhook.triggerConditions as Record<string, unknown> | null;
          const threshold =
            typeof conditions?.percentThreshold === "number"
              ? conditions.percentThreshold
              : 50;

          if (percentComplete >= threshold) {
            tracked.firedWebhookIds.add(webhook.id);

            const payload: Record<string, unknown> = {
              trigger: "playback_progress",
              server: { id: server.id, name: server.name },
              user: { id: tracked.userJellyfinId, name: tracked.userName },
              item: {
                id: tracked.itemId,
                name: tracked.itemName,
                type: tracked.seriesId ? "Episode" : "Movie",
              },
              session: {
                percentComplete: Math.round(percentComplete * 10) / 10,
                playDuration: tracked.playDuration,
              },
              triggeredAt: new Date().toISOString(),
            };

            const jobData: WebhookDeliveryJobData = {
              webhookId: webhook.id,
              serverId: server.id,
              sessionKey: tracked.sessionKey,
              triggerType: webhook.triggerType,
              url: webhook.url,
              headers: (webhook.headers as Record<string, string>) ?? {},
              payload,
            };

            try {
              const boss = await getJobQueue();
              await boss.send(WEBHOOK_DELIVERY_JOB_NAME, jobData);
              log("webhook", {
                action: "enqueued",
                webhookId: webhook.id,
                serverId: server.id,
                user: tracked.userName,
                item: tracked.itemName,
                percent: Math.round(percentComplete),
              });
            } catch (err) {
              log("webhook", {
                action: "enqueue-error",
                webhookId: webhook.id,
                error: formatError(err),
              });
            }
          }
        }
      }
    } catch (err) {
      log("webhook", {
        action: "evaluate-error",
        serverId: server.id,
        error: formatError(err),
      });
    }
  }

  // ============================================================================
  // Utilities
  // ============================================================================

  private countTrackedSessions(): number {
    let total = 0;
    for (const m of this.trackedSessions.values()) {
      total += m.size;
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

  private detectSessionChanges(
    currentSessions: JellyfinSession[],
    trackedSessions: Map<string, TrackedSession>
  ): SessionChanges {
    const currentMap = new Map<string, JellyfinSession>();
    const newSessions: JellyfinSession[] = [];
    const updatedSessions: JellyfinSession[] = [];

    for (const session of currentSessions) {
      const key = this.generateSessionKey(session);
      currentMap.set(key, session);
      if (trackedSessions.has(key)) updatedSessions.push(session);
      else newSessions.push(session);
    }

    const endedSessions: Array<{ key: string; session: TrackedSession }> = [];
    for (const [key, session] of trackedSessions.entries()) {
      if (!currentMap.has(key)) endedSessions.push({ key, session });
    }

    return { newSessions, updatedSessions, endedSessions };
  }

  private calculateDuration(tracked: TrackedSession, currentPaused: boolean): number {
    const wasPaused = tracked.isPaused;
    const now = Date.now();
    const elapsedSinceLastUpdate = Math.floor(
      (now - tracked.lastUpdateTime.getTime()) / 1000
    );

    // Was playing, now paused or still playing - add elapsed time
    if (!wasPaused) {
      return tracked.playDuration + Math.max(0, elapsedSinceLastUpdate);
    }

    // Was paused, now playing or still paused - no change
    return tracked.playDuration;
  }

  private getFinalDuration(tracked: TrackedSession, now: Date): number {
    let finalDuration = tracked.playDuration;
    if (!tracked.isPaused) {
      const timeDiff = Math.floor((now.getTime() - tracked.lastUpdateTime.getTime()) / 1000);
      finalDuration += timeDiff;
    }
    return finalDuration;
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
      lastUpdateTime: toIso(session.lastUpdateTime),
      firedWebhookIds: session.firedWebhookIds
        ? Array.from(session.firedWebhookIds)
        : [],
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

    const firedWebhookIds = Array.isArray(obj.firedWebhookIds)
      ? new Set<number>(obj.firedWebhookIds as number[])
      : undefined;

    return {
      ...(obj as unknown as TrackedSession),
      startTime,
      lastActivityDate: parseDate(obj.lastActivityDate),
      lastPlaybackCheckIn: parseDate(obj.lastPlaybackCheckIn),
      lastUpdateTime: parseDate(obj.lastUpdateTime) ?? startTime,
      firedWebhookIds,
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
