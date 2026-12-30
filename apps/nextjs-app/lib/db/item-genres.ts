import "server-only";

import { items } from "@streamystats/database";
import { type SQL, sql } from "drizzle-orm";

/** An item's genres, or those of its series for an episode that has none. */
export const genresOrSeriesGenres: SQL<string[] | null> =
  sql`CASE WHEN CARDINALITY(${items.genres}) > 0 THEN ${items.genres} ELSE (SELECT series.genres FROM ${items} series WHERE series.id = ${items.seriesId} AND series.server_id = ${items.serverId}) END`;
