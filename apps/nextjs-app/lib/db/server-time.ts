import "server-only";

import { db, servers } from "@streamystats/database";
import { eq, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { cache } from "react";
import { DEFAULT_TIMEZONE } from "@/lib/timezone";

/** The time zone set for a server, in which its days and hours are counted. */
export async function getServerTimezone(
  serverId: number | string,
): Promise<string> {
  return readServerTimezone(Number(serverId));
}

const readServerTimezone = cache(async function readServerTimezone(
  id: number,
): Promise<string> {
  const server = await db.query.servers.findFirst({
    where: eq(servers.id, id),
    columns: { timezone: true },
  });
  return server?.timezone || DEFAULT_TIMEZONE;
});

/**
 * A timestamp column as wall clock time in a time zone, so that DATE and
 * EXTRACT give that zone's day and hour, daylight saving included.
 *
 * The zone is written into the query instead of bound as a parameter: Postgres
 * takes two parameters for two different values, and would no longer see that
 * the selected expression is the one grouped by.
 */
export function atTimezone(column: SQLWrapper, timezone: string): SQL {
  if (!/^[A-Za-z0-9_+\-/]+$/.test(timezone)) {
    throw new Error(`Invalid time zone: ${timezone}`);
  }
  return sql`(${column} AT TIME ZONE ${sql.raw(`'${timezone}'`)})`;
}
