import { type SQL, sql } from "drizzle-orm";
import { itemLibraries, items, libraries } from "./schema";

/**
 * Condition on the `libraries` table that leaves out libraries removed from
 * Jellyfin. The row of a removed library stays as long as an item with history
 * refers to it, but the library sync takes all its item_libraries rows away. A
 * library that never had an item has none either, and is a current one.
 */
export const isCurrentLibrary: SQL<boolean> = sql<boolean>`(EXISTS (SELECT 1 FROM ${itemLibraries} WHERE ${itemLibraries.serverId} = ${libraries.serverId} AND ${itemLibraries.libraryId} = ${libraries.id}) OR NOT EXISTS (SELECT 1 FROM ${items} WHERE ${items.serverId} = ${libraries.serverId} AND ${items.libraryId} = ${libraries.id}))`;
