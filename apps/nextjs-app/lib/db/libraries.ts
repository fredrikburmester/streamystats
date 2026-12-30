import "server-only";

import { db, isCurrentLibrary, libraries } from "@streamystats/database";
import { and, eq } from "drizzle-orm";
import { getStatisticsExclusions } from "./exclusions";

export const getLibraries = async ({
  serverId,
  userId,
  includeStatisticsExcluded = false,
}: {
  serverId: number;
  userId?: string;
  /**
   * When true, skip only the library filters from `getStatisticsExclusions`
   * (server excludedLibraryIds / user folder allowlist). Other query constraints
   * are unchanged. Intended for the statistics exclusions manager UI.
   */
  includeStatisticsExcluded?: boolean;
}) => {
  if (includeStatisticsExcluded) {
    return await db
      .select()
      .from(libraries)
      .where(and(eq(libraries.serverId, serverId), isCurrentLibrary));
  }

  const { librariesTableExclusion } = await getStatisticsExclusions(
    serverId,
    userId,
  );

  return await db
    .select()
    .from(libraries)
    .where(
      and(
        eq(libraries.serverId, serverId),
        isCurrentLibrary,
        librariesTableExclusion,
      ),
    );
};

export const getLibrary = async ({
  serverId,
  libraryId,
}: {
  serverId: number;
  libraryId: number;
}) => {
  return await db.query.libraries.findFirst({
    where: and(
      eq(libraries.serverId, serverId),
      eq(libraries.id, String(libraryId)),
    ),
  });
};
