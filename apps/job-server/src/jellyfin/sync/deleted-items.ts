import { eq, and, isNull, inArray } from "drizzle-orm";
import {
  db,
  items,
  sessions,
  libraries,
  hiddenRecommendations,
  Server,
} from "@streamystats/database";
import { JellyfinClient, MinimalJellyfinItem } from "../client";
import { getIdentityKeys } from "./item-identity";
import { findRemovedLibraries } from "./libraries";
import { formatSyncLogLine } from "./sync-log";

export interface CleanupMetrics {
  startTime: Date;
  endTime?: Date;
  duration?: number;
  librariesScanned: number;
  itemsScanned: number;
  jellyfinItemsCount: number;
  databaseItemsCount: number;
  itemsSoftDeleted: number;
  itemsMigrated: number;
  sessionsMigrated: number;
  hiddenRecommendationsDeleted: number;
  hiddenRecommendationsMigrated: number;
  apiRequests: number;
  databaseOperations: number;
  errors: number;
  peakMemoryMB?: number;
}

export interface CleanupResult {
  status: "success" | "partial" | "error";
  metrics: CleanupMetrics;
  errors?: string[];
}

interface MatchResult {
  type: "deleted" | "migrated" | "exists";
  oldItemId: string;
  newItemId?: string;
  matchReason?: string;
}

interface LibraryCleanupResult {
  itemsToDelete: string[];
  itemsToMigrate: Array<{ oldId: string; newId: string; reason: string }>;
  itemsScanned: number;
}

/**
 * Get current memory usage in MB
 */
function getMemoryUsageMB(): number {
  const usage = process.memoryUsage();
  return Math.round(usage.heapUsed / 1024 / 1024);
}

/**
 * Detect and handle deleted items from Jellyfin server.
 * - Soft deletes items no longer in Jellyfin
 * - Migrates sessions/recommendations for re-added items (same providerIds but different ID)
 *
 * Memory optimization: Processes database items per-library to limit memory usage.
 * Jellyfin items are still loaded globally for cross-library matching support.
 */
export async function cleanupDeletedItems(
  server: Server
): Promise<CleanupResult> {
  const metrics: CleanupMetrics = {
    startTime: new Date(),
    librariesScanned: 0,
    itemsScanned: 0,
    jellyfinItemsCount: 0,
    databaseItemsCount: 0,
    itemsSoftDeleted: 0,
    itemsMigrated: 0,
    sessionsMigrated: 0,
    hiddenRecommendationsDeleted: 0,
    hiddenRecommendationsMigrated: 0,
    apiRequests: 0,
    databaseOperations: 0,
    errors: 0,
    peakMemoryMB: getMemoryUsageMB(),
  };
  const errors: string[] = [];

  const updatePeakMemory = () => {
    const currentMB = getMemoryUsageMB();
    if (currentMB > (metrics.peakMemoryMB || 0)) {
      metrics.peakMemoryMB = currentMB;
    }
  };

  try {
    const client = JellyfinClient.fromServer(server);

    console.info(
      formatSyncLogLine("deleted-items-cleanup", {
        server: server.name,
        page: 0,
        processed: 0,
        inserted: 0,
        updated: 0,
        errors: 0,
        processMs: 0,
        totalProcessed: 0,
        memoryMB: getMemoryUsageMB(),
        phase: "start",
      })
    );

    // Safety check: Verify server is reachable before proceeding
    const serverHealthy = await client.isServerHealthy();
    if (!serverHealthy) {
      console.warn(
        formatSyncLogLine("deleted-items-cleanup", {
          server: server.name,
          page: -1,
          processed: 0,
          inserted: 0,
          updated: 0,
          errors: 1,
          processMs: 0,
          totalProcessed: 0,
          message: "Server unreachable - aborting to prevent false deletions",
          phase: "abort",
        })
      );
      metrics.endTime = new Date();
      metrics.duration =
        metrics.endTime.getTime() - metrics.startTime.getTime();
      metrics.errors++;
      return {
        status: "error",
        metrics,
        errors: [
          "Server unreachable - cleanup aborted to prevent marking all items as deleted",
        ],
      };
    }

    // Get all libraries for this server
    const serverLibraries = await db
      .select()
      .from(libraries)
      .where(eq(libraries.serverId, server.id));

    metrics.databaseOperations++;

    const { removedIds, listedIds } = await findRemovedLibraries({
      serverId: server.id,
      client,
    });

    // Phase 1: Build global Jellyfin lookup maps (needed for cross-library matching)
    const jellyfinItemsMap = new Map<string, MinimalJellyfinItem>();
    const providerIdToJellyfinItem = new Map<string, MinimalJellyfinItem>();
    // Fallback maps using stable attributes (not IDs that change on re-add)
    const episodeKeyToJellyfinItem = new Map<string, MinimalJellyfinItem>();
    const seasonKeyToJellyfinItem = new Map<string, MinimalJellyfinItem>();
    const seriesKeyToJellyfinItem = new Map<string, MinimalJellyfinItem>();

    // Track which libraries we successfully fetched - if any fail, we should not delete items from those libraries
    const successfullyFetchedLibraries = new Set<string>();
    const failedLibraries: string[] = [];

    for (const library of serverLibraries) {
      if (removedIds.has(library.id)) {
        continue;
      }
      try {
        metrics.apiRequests++;
        const libraryItems = await client.getAllItemsMinimal(library.id);
        metrics.librariesScanned++;
        successfullyFetchedLibraries.add(library.id);

        // Build all lookup maps in a single pass
        for (const item of libraryItems) {
          jellyfinItemsMap.set(item.Id, item);

          // Index by the provider ids that identify the item (IMDB, TMDB, etc.)
          for (const key of getIdentityKeys({
            type: item.Type,
            providerIds: item.ProviderIds,
          })) {
            providerIdToJellyfinItem.set(key, item);
          }

          // Index episodes by seriesName + year + season + episode (stable across re-adds)
          if (
            item.Type === "Episode" &&
            item.SeriesName &&
            item.ProductionYear &&
            item.IndexNumber !== undefined &&
            item.ParentIndexNumber !== undefined
          ) {
            const key = `episode:${item.SeriesName.toLowerCase()}:${
              item.ProductionYear
            }:${item.ParentIndexNumber}:${item.IndexNumber}`;
            episodeKeyToJellyfinItem.set(key, item);
          }

          // Index seasons by seriesName + year + seasonNumber
          if (
            item.Type === "Season" &&
            item.SeriesName &&
            item.ProductionYear &&
            item.IndexNumber !== undefined
          ) {
            const key = `season:${item.SeriesName.toLowerCase()}:${
              item.ProductionYear
            }:${item.IndexNumber}`;
            seasonKeyToJellyfinItem.set(key, item);
          }

          // Index series by name + year
          if (item.Type === "Series" && item.Name && item.ProductionYear) {
            const key = `series:${item.Name.toLowerCase()}:${
              item.ProductionYear
            }`;
            seriesKeyToJellyfinItem.set(key, item);
          }
        }

        updatePeakMemory();

        console.info(
          formatSyncLogLine("deleted-items-cleanup", {
            server: server.name,
            page: metrics.librariesScanned,
            processed: libraryItems.length,
            inserted: 0,
            updated: 0,
            errors: 0,
            processMs: 0,
            totalProcessed: jellyfinItemsMap.size,
            libraryId: library.id,
            libraryName: library.name,
            memoryMB: getMemoryUsageMB(),
            phase: "fetch",
          })
        );
      } catch (error) {
        metrics.errors++;
        failedLibraries.push(library.id);
        errors.push(
          `Library ${library.name}: ${
            error instanceof Error ? error.message : "Unknown error"
          }`
        );
        console.warn(
          formatSyncLogLine("deleted-items-cleanup", {
            server: server.name,
            page: 0,
            processed: 0,
            inserted: 0,
            updated: 0,
            errors: 1,
            processMs: 0,
            totalProcessed: 0,
            libraryId: library.id,
            libraryName: library.name,
            message: `Failed to fetch library items - will skip deletion for this library`,
            error: error instanceof Error ? error.message : "Unknown error",
            phase: "fetch-error",
          })
        );
      }
    }

    // A removed library has no items, but they can have moved to another one.
    // They're gone only when every other library was looked through.
    if (
      failedLibraries.length === 0 &&
      listedIds.every((id) => successfullyFetchedLibraries.has(id))
    ) {
      for (const libraryId of removedIds) {
        successfullyFetchedLibraries.add(libraryId);
      }
    }

    metrics.jellyfinItemsCount = jellyfinItemsMap.size;

    console.info(
      formatSyncLogLine("deleted-items-cleanup", {
        server: server.name,
        page: 0,
        processed: 0,
        inserted: 0,
        updated: 0,
        errors: 0,
        processMs: 0,
        totalProcessed: 0,
        jellyfinItems: metrics.jellyfinItemsCount,
        providerIdEntries: providerIdToJellyfinItem.size,
        episodeKeyEntries: episodeKeyToJellyfinItem.size,
        memoryMB: getMemoryUsageMB(),
        phase: "maps-built",
      })
    );

    // Safety check: Count database items to compare with Jellyfin
    const dbItemCount = await db
      .select({ count: items.id })
      .from(items)
      .where(and(eq(items.serverId, server.id), isNull(items.deletedAt)));
    metrics.databaseOperations++;

    const totalDbItems = dbItemCount.length;

    // Abort if Jellyfin returns 0 items but we have items in database
    // This prevents marking everything as deleted due to server issues
    if (metrics.jellyfinItemsCount === 0 && totalDbItems > 0) {
      console.warn(
        formatSyncLogLine("deleted-items-cleanup", {
          server: server.name,
          page: -1,
          processed: 0,
          inserted: 0,
          updated: 0,
          errors: 1,
          processMs: 0,
          totalProcessed: 0,
          message: `Jellyfin returned 0 items but database has ${totalDbItems} items - aborting`,
          phase: "abort",
        })
      );
      metrics.endTime = new Date();
      metrics.duration =
        metrics.endTime.getTime() - metrics.startTime.getTime();
      metrics.errors++;
      return {
        status: "error",
        metrics,
        errors: [
          `Jellyfin returned 0 items but database has ${totalDbItems} items - cleanup aborted to prevent false deletions`,
        ],
      };
    }

    // Phase 2: Process database items per-library to limit memory usage
    // IMPORTANT: Only process libraries that were successfully fetched from Jellyfin
    // If a library fetch failed (timeout, etc.), we must NOT mark its items as deleted
    const allItemsToDelete: string[] = [];
    const removedLibraryItemIds = new Set<string>();
    const allItemsToMigrate: Array<{
      oldId: string;
      newId: string;
      reason: string;
    }> = [];

    const episodeByNumber = indexWithoutYear(episodeKeyToJellyfinItem);

    for (const library of serverLibraries) {
      // Skip libraries that failed to fetch - we cannot safely determine what's deleted
      if (!successfullyFetchedLibraries.has(library.id)) {
        console.info(
          formatSyncLogLine("deleted-items-cleanup", {
            server: server.name,
            page: 0,
            processed: 0,
            inserted: 0,
            updated: 0,
            errors: 0,
            processMs: 0,
            totalProcessed: metrics.itemsScanned,
            libraryId: library.id,
            libraryName: library.name,
            message: "Skipping library - not known what Jellyfin still has",
            phase: "library-skipped",
          })
        );
        continue;
      }

      const result = await processLibraryItems(
        server.id,
        library.id,
        library.name,
        jellyfinItemsMap,
        providerIdToJellyfinItem,
        episodeKeyToJellyfinItem,
        seasonKeyToJellyfinItem,
        seriesKeyToJellyfinItem,
        episodeByNumber,
        metrics
      );

      allItemsToDelete.push(...result.itemsToDelete);
      if (removedIds.has(library.id)) {
        for (const itemId of result.itemsToDelete) {
          removedLibraryItemIds.add(itemId);
        }
      }
      allItemsToMigrate.push(...result.itemsToMigrate);
      metrics.itemsScanned += result.itemsScanned;
      metrics.databaseItemsCount += result.itemsScanned;

      updatePeakMemory();

      console.info(
        formatSyncLogLine("deleted-items-cleanup", {
          server: server.name,
          page: 0,
          processed: result.itemsScanned,
          inserted: 0,
          updated: 0,
          errors: 0,
          processMs: 0,
          totalProcessed: metrics.itemsScanned,
          libraryId: library.id,
          libraryName: library.name,
          toDelete: result.itemsToDelete.length,
          toMigrate: result.itemsToMigrate.length,
          memoryMB: getMemoryUsageMB(),
          phase: "library-processed",
        })
      );
    }

    console.info(
      formatSyncLogLine("deleted-items-cleanup", {
        server: server.name,
        page: 0,
        processed: 0,
        inserted: 0,
        updated: 0,
        errors: 0,
        processMs: 0,
        totalProcessed: 0,
        toDelete: allItemsToDelete.length,
        toMigrate: allItemsToMigrate.length,
        librariesProcessed: successfullyFetchedLibraries.size,
        librariesSkipped: failedLibraries.length,
        memoryMB: getMemoryUsageMB(),
        phase: "analysis",
      })
    );

    // Phase 3: Process deletions in batches
    if (allItemsToDelete.length > 0) {
      const batchSize = 100;
      for (let i = 0; i < allItemsToDelete.length; i += batchSize) {
        const batch = allItemsToDelete.slice(i, i + batchSize);

        // Soft delete items
        metrics.databaseOperations++;
        await db
          .update(items)
          .set({ deletedAt: new Date() })
          .where(and(inArray(items.id, batch), eq(items.serverId, server.id)));

        // Delete hidden recommendations for these items. A library that was only
        // disabled comes back with all its items, so its choices are kept.
        const forgottenItemIds = batch.filter(
          (itemId) => !removedLibraryItemIds.has(itemId)
        );
        metrics.databaseOperations++;
        const deletedRecs = await db
          .delete(hiddenRecommendations)
          .where(and(inArray(hiddenRecommendations.itemId, forgottenItemIds), eq(hiddenRecommendations.serverId, server.id)))
          .returning({ id: hiddenRecommendations.id });

        metrics.itemsSoftDeleted += batch.length;
        metrics.hiddenRecommendationsDeleted += deletedRecs.length;
      }
    }

    // Phase 4: Process migrations
    for (const migration of allItemsToMigrate) {
      try {
        await migrateItem({ oldItemId: migration.oldId, newItemId: migration.newId, serverId: server.id, metrics });
        metrics.itemsMigrated++;
      } catch (error) {
        metrics.errors++;
        errors.push(
          `Migration ${migration.oldId} -> ${migration.newId}: ${
            error instanceof Error ? error.message : "Unknown error"
          }`
        );
      }
    }

    metrics.endTime = new Date();
    metrics.duration = metrics.endTime.getTime() - metrics.startTime.getTime();
    updatePeakMemory();

    console.info(
      formatSyncLogLine("deleted-items-cleanup", {
        server: server.name,
        page: -1,
        processed: metrics.itemsScanned,
        inserted: 0,
        updated: 0,
        errors: metrics.errors,
        processMs: metrics.duration,
        totalProcessed: metrics.itemsScanned,
        deleted: metrics.itemsSoftDeleted,
        migrated: metrics.itemsMigrated,
        sessionsMigrated: metrics.sessionsMigrated,
        hiddenRecsDeleted: metrics.hiddenRecommendationsDeleted,
        hiddenRecsMigrated: metrics.hiddenRecommendationsMigrated,
        peakMemoryMB: metrics.peakMemoryMB,
        phase: "complete",
      })
    );

    if (errors.length > 0) {
      return { status: "partial", metrics, errors };
    }

    return { status: "success", metrics };
  } catch (error) {
    metrics.endTime = new Date();
    metrics.duration = metrics.endTime.getTime() - metrics.startTime.getTime();
    metrics.errors++;

    console.error(
      formatSyncLogLine("deleted-items-cleanup", {
        server: server.name,
        page: -1,
        processed: 0,
        inserted: 0,
        updated: 0,
        errors: 1,
        processMs: metrics.duration || 0,
        totalProcessed: 0,
        message: "Cleanup failed",
        error: error instanceof Error ? error.message : "Unknown error",
      })
    );

    return {
      status: "error",
      metrics,
      errors: [error instanceof Error ? error.message : "Unknown error"],
    };
  }
}

/**
 * Index episodes by series, season and episode number alone. Looking through all
 * of them for each item blocks the server for minutes when a library is removed.
 */
function indexWithoutYear(
  episodeKeyToJellyfinItem: Map<string, MinimalJellyfinItem>
): Map<string, MinimalJellyfinItem> {
  const byNumber = new Map<string, MinimalJellyfinItem>();
  for (const [key, item] of episodeKeyToJellyfinItem) {
    const keyParts = key.split(":");
    const keyWithoutYear = `${keyParts[1]}:${keyParts[3]}:${keyParts[4]}`;
    if (!byNumber.has(keyWithoutYear)) {
      byNumber.set(keyWithoutYear, item);
    }
  }
  return byNumber;
}

/**
 * Process database items for a single library.
 * This limits memory usage by only loading one library's DB items at a time.
 */
async function processLibraryItems(
  serverId: number,
  libraryId: string,
  libraryName: string,
  jellyfinItemsMap: Map<string, MinimalJellyfinItem>,
  providerIdToJellyfinItem: Map<string, MinimalJellyfinItem>,
  episodeKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  seasonKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  seriesKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  episodeByNumber: Map<string, MinimalJellyfinItem>,
  metrics: CleanupMetrics
): Promise<LibraryCleanupResult> {
  // Fetch database items for THIS library only
  metrics.databaseOperations++;
  const databaseItems = await db
    .select({
      id: items.id,
      name: items.name,
      type: items.type,
      providerIds: items.providerIds,
      seriesName: items.seriesName,
      productionYear: items.productionYear,
      indexNumber: items.indexNumber,
      parentIndexNumber: items.parentIndexNumber,
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverId),
        eq(items.libraryId, libraryId),
        isNull(items.deletedAt)
      )
    );

  const itemsToDelete: string[] = [];
  const itemsToMigrate: Array<{
    oldId: string;
    newId: string;
    reason: string;
  }> = [];

  for (const dbItem of databaseItems) {
    const matchResult = matchItem(
      dbItem,
      jellyfinItemsMap,
      providerIdToJellyfinItem,
      episodeKeyToJellyfinItem,
      seasonKeyToJellyfinItem,
      seriesKeyToJellyfinItem,
      episodeByNumber
    );

    if (matchResult.type === "deleted") {
      itemsToDelete.push(dbItem.id);
    } else if (matchResult.type === "migrated" && matchResult.newItemId) {
      itemsToMigrate.push({
        oldId: dbItem.id,
        newId: matchResult.newItemId,
        reason: matchResult.matchReason || "unknown",
      });
    }
  }

  return {
    itemsToDelete,
    itemsToMigrate,
    itemsScanned: databaseItems.length,
  };
}

/**
 * Match a database item against Jellyfin items to determine its status
 */
function matchItem(
  dbItem: {
    id: string;
    name: string;
    type: string;
    providerIds: unknown;
    seriesName: string | null;
    productionYear: number | null;
    indexNumber: number | null;
    parentIndexNumber: number | null;
  },
  jellyfinItemsMap: Map<string, MinimalJellyfinItem>,
  providerIdToJellyfinItem: Map<string, MinimalJellyfinItem>,
  episodeKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  seasonKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  seriesKeyToJellyfinItem: Map<string, MinimalJellyfinItem>,
  episodeByNumber: Map<string, MinimalJellyfinItem>
): MatchResult {
  // Check if item exists with same ID
  if (jellyfinItemsMap.has(dbItem.id)) {
    return { type: "exists", oldItemId: dbItem.id };
  }

  // Item not found by ID - check if it was re-added with different ID

  // 1. Check by ProviderIds first (IMDB, TMDB, etc.) - most reliable
  for (const key of getIdentityKeys(dbItem)) {
    const match = providerIdToJellyfinItem.get(key);
    if (match && match.Id !== dbItem.id) {
      return {
        type: "migrated",
        oldItemId: dbItem.id,
        newItemId: match.Id,
        matchReason: key,
      };
    }
  }

  // 2. Fallback: Match by stable attributes (name, year, etc.)
  // Episodes: type + series_name + index_number + parent_index_number (+ optional production_year)
  if (
    dbItem.type === "Episode" &&
    dbItem.seriesName &&
    dbItem.indexNumber !== null &&
    dbItem.parentIndexNumber !== null
  ) {
    // Try with production year first if available
    if (dbItem.productionYear) {
      const keyWithYear = `episode:${dbItem.seriesName.toLowerCase()}:${
        dbItem.productionYear
      }:${dbItem.parentIndexNumber}:${dbItem.indexNumber}`;
      const match = episodeKeyToJellyfinItem.get(keyWithYear);
      if (match && match.Id !== dbItem.id) {
        return {
          type: "migrated",
          oldItemId: dbItem.id,
          newItemId: match.Id,
          matchReason: keyWithYear,
        };
      }
    }
    // Fallback: match without year
    const match = episodeByNumber.get(
      `${dbItem.seriesName.toLowerCase()}:${dbItem.parentIndexNumber}:${dbItem.indexNumber}`
    );
    if (match && match.Id !== dbItem.id) {
      return {
        type: "migrated",
        oldItemId: dbItem.id,
        newItemId: match.Id,
        matchReason: `episode:${dbItem.seriesName}:S${dbItem.parentIndexNumber}E${dbItem.indexNumber}`,
      };
    }
  }

  // Season: type + series_name + index_number (+ optional production_year)
  if (
    dbItem.type === "Season" &&
    dbItem.seriesName &&
    dbItem.indexNumber !== null
  ) {
    // Try with production year first if available
    if (dbItem.productionYear) {
      const keyWithYear = `season:${dbItem.seriesName.toLowerCase()}:${
        dbItem.productionYear
      }:${dbItem.indexNumber}`;
      const match = seasonKeyToJellyfinItem.get(keyWithYear);
      if (match && match.Id !== dbItem.id) {
        return {
          type: "migrated",
          oldItemId: dbItem.id,
          newItemId: match.Id,
          matchReason: keyWithYear,
        };
      }
    }
    // Fallback: search without year by iterating through all season keys
    for (const [key, item] of seasonKeyToJellyfinItem) {
      const keyParts = key.split(":");
      if (
        keyParts[1] === dbItem.seriesName.toLowerCase() &&
        keyParts[3] === String(dbItem.indexNumber) &&
        item.Id !== dbItem.id
      ) {
        return {
          type: "migrated",
          oldItemId: dbItem.id,
          newItemId: item.Id,
          matchReason: `season:${dbItem.seriesName}:${dbItem.indexNumber}`,
        };
      }
    }
  }

  // Series: name + type + production_year
  if (dbItem.type === "Series" && dbItem.name && dbItem.productionYear) {
    const key = `series:${dbItem.name.toLowerCase()}:${dbItem.productionYear}`;
    const match = seriesKeyToJellyfinItem.get(key);
    if (match && match.Id !== dbItem.id) {
      return {
        type: "migrated",
        oldItemId: dbItem.id,
        newItemId: match.Id,
        matchReason: key,
      };
    }
  }

  // Item is truly deleted
  return { type: "deleted", oldItemId: dbItem.id };
}

/**
 * Migrate sessions and hidden recommendations from old item ID to new item ID
 */
async function migrateItem({
  oldItemId,
  newItemId,
  serverId,
  metrics,
}: {
  oldItemId: string;
  newItemId: string;
  serverId: number;
  metrics: CleanupMetrics;
}): Promise<void> {
  // Migrate sessions
  metrics.databaseOperations++;
  const migratedSessions = await db
    .update(sessions)
    .set({ itemId: newItemId })
    .where(and(eq(sessions.itemId, oldItemId), eq(sessions.serverId, serverId)))
    .returning({ id: sessions.id });

  metrics.sessionsMigrated += migratedSessions.length;

  // Migrate hidden recommendations
  metrics.databaseOperations++;
  const migratedRecs = await db
    .update(hiddenRecommendations)
    .set({ itemId: newItemId })
    .where(and(eq(hiddenRecommendations.itemId, oldItemId), eq(hiddenRecommendations.serverId, serverId)))
    .returning({ id: hiddenRecommendations.id });

  metrics.hiddenRecommendationsMigrated += migratedRecs.length;

  // Soft delete the old item
  metrics.databaseOperations++;
  await db
    .update(items)
    .set({ deletedAt: new Date() })
    .where(and(eq(items.id, oldItemId), eq(items.serverId, serverId)));
}

export { CleanupMetrics as DeletedItemsCleanupMetrics };
