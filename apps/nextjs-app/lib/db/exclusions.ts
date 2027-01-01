import "server-only";

import {
  db,
  itemLibraries,
  items,
  libraries,
  servers,
  sessions,
  userItemLimits,
  users,
  userVisibleItems,
} from "@streamystats/database";
import type { AnyColumn } from "drizzle-orm";
import { and, eq, inArray, not, notInArray, type SQL, sql } from "drizzle-orm";
import { cache } from "react";

export interface ExclusionSettings {
  excludedUserIds: string[];
  excludedLibraryIds: string[];
}

/**
 * Get exclusion settings for a server. Every statistics query on a page asks
 * for them, so they're read once per server request (React's cache), and a
 * change shows on the next request.
 */
export async function getExclusionSettings(
  serverId: number | string,
): Promise<ExclusionSettings> {
  return readExclusionSettings(Number(serverId));
}

const readExclusionSettings = cache(async function readExclusionSettings(
  id: number,
): Promise<ExclusionSettings> {
  const server = await db.query.servers.findFirst({
    where: eq(servers.id, id),
    columns: {
      excludedUserIds: true,
      excludedLibraryIds: true,
    },
  });

  return {
    excludedUserIds: server?.excludedUserIds ?? [],
    excludedLibraryIds: server?.excludedLibraryIds ?? [],
  };
});

interface ViewerAccess {
  /** The libraries a user can open, or null for all of them */
  allowedLibraryIds: string[] | null;
  /** Whether Jellyfin hides single items from them, by age rating or tag */
  hasItemLimits: boolean;
}

const UNRESTRICTED: ViewerAccess = {
  allowedLibraryIds: null,
  hasItemLimits: false,
};

/**
 * What a user is allowed to see in Jellyfin. A user who isn't in the database
 * yet gets no libraries: what they may see is unknown until they're synced.
 * Admins and API keys never get here, since callers leave the user out for them.
 */
const readViewerAccess = cache(async function readViewerAccess(
  id: number,
  userId: string,
): Promise<ViewerAccess> {
  const [user] = await db
    .select({
      enableAllFolders: users.enableAllFolders,
      enabledFolders: users.enabledFolders,
      isAdministrator: users.isAdministrator,
      limitedUserId: userItemLimits.userId,
    })
    .from(users)
    .leftJoin(
      userItemLimits,
      and(
        eq(userItemLimits.serverId, users.serverId),
        eq(userItemLimits.userId, users.id),
      ),
    )
    .where(and(eq(users.id, userId), eq(users.serverId, id)))
    .limit(1);

  if (!user) {
    return { allowedLibraryIds: [], hasItemLimits: false };
  }
  if (user.isAdministrator) {
    return UNRESTRICTED;
  }

  return {
    allowedLibraryIds: user.enableAllFolders
      ? null
      : (user.enabledFolders ?? []),
    hasItemLimits: user.limitedUserId !== null,
  };
});

/**
 * Keep the rows of the 'items' table that Jellyfin shows a user with limits on
 * single items. The job server keeps the list; until it has one, nothing passes.
 */
function buildVisibleItemCondition(userId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM ${userVisibleItems} WHERE ${userVisibleItems.serverId} = ${items.serverId} AND ${userVisibleItems.userId} = ${userId} AND ${userVisibleItems.itemId} = ${items.id})`;
}

/**
 * Build the library condition for rows of the 'items' table. An item can be in
 * several libraries while items.library_id only holds one of them, so it passes
 * when any of its libraries does. The others are in item_libraries, and an item
 * with nothing recorded there is judged by its own library alone.
 */
export function buildItemLibraryCondition(
  buildLibraryCondition: (column: AnyColumn) => SQL | undefined,
): SQL | undefined {
  const ownLibrary = buildLibraryCondition(items.libraryId);
  const recordedLibrary = buildLibraryCondition(itemLibraries.libraryId);
  if (!ownLibrary || !recordedLibrary) {
    return undefined;
  }
  return sql`(${ownLibrary} OR EXISTS (SELECT 1 FROM ${itemLibraries} WHERE ${itemLibraries.serverId} = ${items.serverId} AND ${itemLibraries.itemId} = ${items.id} AND ${recordedLibrary}))`;
}

/**
 * Unified helper to get all exclusion filters for statistics queries.
 * When userId is provided and the user has folder restrictions, library filters
 * switch from blocklist (notInArray) to allowlist (inArray) mode. The items
 * filter also leaves out what the user's age rating and tag limits hide.
 */
export async function getStatisticsExclusions(
  serverId: number | string,
  userId?: string,
) {
  const [settings, { allowedLibraryIds, hasItemLimits }] = await Promise.all([
    getExclusionSettings(serverId),
    userId === undefined
      ? UNRESTRICTED
      : readViewerAccess(Number(serverId), userId),
  ]);
  const { excludedUserIds, excludedLibraryIds } = settings;

  const hasUserExclusions = excludedUserIds.length > 0;

  // Remove server-excluded libraries from user's allowed set
  let effectiveAllowedIds: string[] | null = allowedLibraryIds;
  if (effectiveAllowedIds !== null && excludedLibraryIds.length > 0) {
    const excludedSet = new Set(excludedLibraryIds);
    effectiveAllowedIds = effectiveAllowedIds.filter(
      (id) => !excludedSet.has(id),
    );
  }

  const useAllowlist = effectiveAllowedIds !== null;
  const hasLibraryExclusions = useAllowlist || excludedLibraryIds.length > 0;

  // Build library condition for a given column, handling allowlist vs blocklist
  const buildLibraryCondition = (column: AnyColumn): SQL | undefined => {
    if (useAllowlist) {
      const ids = effectiveAllowedIds as string[];
      return ids.length > 0 ? inArray(column, ids) : sql`false`;
    }
    return excludedLibraryIds.length > 0
      ? notInArray(column, excludedLibraryIds)
      : undefined;
  };

  const visibleItemCondition =
    hasItemLimits && userId !== undefined
      ? buildVisibleItemCondition(userId)
      : undefined;

  return {
    ...settings,

    // Whether the viewer may see less than the whole server. Server exclusions
    // alone don't count.
    isViewerRestricted: useAllowlist || hasItemLimits,

    // The effective allowed library IDs (null = no user restriction)
    allowedLibraryIds: effectiveAllowedIds,

    // Boolean flags for easy checking
    hasUserExclusions,
    hasLibraryExclusions,
    requiresItemsJoin: hasLibraryExclusions || hasItemLimits,

    // Pre-built SQL conditions for common tables

    // For 'sessions' table queries
    userExclusion: hasUserExclusions
      ? notInArray(sessions.userId, excludedUserIds)
      : undefined,

    // For queries involving 'items' table (either direct or joined)
    itemLibraryExclusion: and(
      buildItemLibraryCondition(buildLibraryCondition),
      visibleItemCondition,
    ),

    // For 'users' table queries
    usersTableExclusion: hasUserExclusions
      ? notInArray(users.id, excludedUserIds)
      : undefined,

    // For 'libraries' table queries
    librariesTableExclusion: buildLibraryCondition(libraries.id),
  };
}

/**
 * Build a SQL condition to exclude users from a sessions query.
 * Returns undefined if no users are excluded.
 */
export function buildUserExclusionCondition(
  excludedUserIds: string[],
): SQL | undefined {
  if (excludedUserIds.length === 0) {
    return undefined;
  }
  return notInArray(sessions.userId, excludedUserIds);
}

/**
 * Build a SQL condition to exclude items from excluded libraries.
 * This should be used when joining sessions with items.
 * Returns undefined if no libraries are excluded.
 */
export function buildLibraryExclusionCondition(
  excludedLibraryIds: string[],
): SQL | undefined {
  if (excludedLibraryIds.length === 0) {
    return undefined;
  }
  return buildItemLibraryCondition((column) =>
    notInArray(column, excludedLibraryIds),
  );
}

/**
 * Get item IDs that belong to excluded libraries only.
 * Useful when you need to filter sessions without joining items table.
 */
export async function getExcludedItemIds(
  serverId: number,
  excludedLibraryIds: string[],
): Promise<string[]> {
  const libraryCondition = buildLibraryExclusionCondition(excludedLibraryIds);
  if (!libraryCondition) {
    return [];
  }

  const excludedItems = await db
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.serverId, serverId), not(libraryCondition)));

  return excludedItems.map((item) => item.id);
}

/**
 * Helper to add exclusion conditions to an existing conditions array.
 * Modifies the array in place and returns it for chaining.
 */
export function addExclusionConditions(
  conditions: SQL[],
  exclusions: ExclusionSettings,
): SQL[] {
  const userCondition = buildUserExclusionCondition(exclusions.excludedUserIds);
  if (userCondition) {
    conditions.push(userCondition);
  }

  const libraryCondition = buildLibraryExclusionCondition(
    exclusions.excludedLibraryIds,
  );
  if (libraryCondition) {
    conditions.push(libraryCondition);
  }

  return conditions;
}
