import "server-only";

import { itemPeople, items } from "@streamystats/database";
import { type SQL, sql } from "drizzle-orm";

/**
 * The item whose credits count for a played episode, to match with
 * item_people.item_id. Jellyfin credits everyone who was ever in a show on the
 * series, so an episode goes by its own credits. Only one without any, whose
 * people Jellyfin doesn't know or aren't synced yet, goes by the series.
 */
export const creditedItemId: SQL = sql`CASE WHEN EXISTS (SELECT 1 FROM ${itemPeople} own_credits WHERE own_credits.item_id = ${items.id} AND own_credits.server_id = ${items.serverId}) THEN ${items.id} ELSE ${items.seriesId} END`;
