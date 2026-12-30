import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { db } from "@streamystats/database";
import type { NewSession } from "@streamystats/database/schema";
import { items, sessions, users } from "@streamystats/database/schema";
import { and, between, eq, isNull, or, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
// @ts-expect-error - stream-json doesn't have types
import { parser } from "stream-json";
// @ts-expect-error - stream-json doesn't have types
import { parser as jsonlParser } from "stream-json/jsonl/Parser";
// @ts-expect-error - stream-json doesn't have types
import { streamArray } from "stream-json/streamers/StreamArray";
import { requireAdmin } from "@/lib/api-auth";
import {
  getJellystatPlays,
  isJellystatPlay,
  mapJellystatPlay,
} from "@/lib/jellystatPlays";

export async function POST(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const serverId = url.searchParams.get("serverId");

    if (!serverId) {
      return NextResponse.json(
        { error: "Server ID is required" },
        { status: 400 },
      );
    }

    const serverIdNum = Number(serverId);
    if (Number.isNaN(serverIdNum)) {
      return NextResponse.json({ error: "Invalid server ID" }, { status: 400 });
    }

    // Require admin for data import on this server
    const { error } = await requireAdmin(serverIdNum);
    if (error) return error;

    if (!req.body) {
      return NextResponse.json({ error: "No body provided" }, { status: 400 });
    }

    const input = Readable.fromWeb(
      req.body as import("stream/web").ReadableStream,
    );
    let processedCount = 0;
    let importedCount = 0;
    let existingCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    const importPlays = async (records: AsyncIterable<{ value: unknown }>) => {
      for await (const { value } of records) {
        for (const play of getJellystatPlays(value)) {
          processedCount++;
          try {
            if (!isJellystatPlay(play)) {
              throw new Error("Missing required session ID or date");
            }
            const mapped = mapJellystatPlay({ play, serverId: serverIdNum });
            if ("skipped" in mapped) {
              skippedCount++;
            } else if (
              play.imported &&
              (await isInPlaybackReportingImport(mapped.session))
            ) {
              existingCount++;
            } else if (await saveSession(mapped.session)) {
              importedCount++;
            } else {
              existingCount++;
            }
          } catch (error) {
            console.error("Failed to import session:", error);
            errorCount++;
          }
        }
      }
    };

    if (await startsWithObject(input)) {
      await pipeline(input, jsonlParser({ checkErrors: true }), importPlays);
    } else {
      await pipeline(input, parser(), streamArray(), importPlays);
    }

    if (processedCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            "No plays found. Check that the file is a Jellystat backup that includes the Activity table.",
          message: "Import failed - no sessions found",
        },
        { status: 400 },
      );
    }

    const counts = {
      imported_count: importedCount,
      total_count: processedCount,
      existing_count: existingCount,
      skipped_count: skippedCount,
      error_count: errorCount,
    };

    if (importedCount + existingCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error: `None of the ${processedCount} sessions could be imported: ${skippedCount} without a usable date or duration, ${errorCount} failed. The server log has the details.`,
          message: "Import failed",
          ...counts,
        },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      message: `Imported ${importedCount} of ${processedCount} sessions from Jellystats`,
      ...counts,
    });
  } catch (error) {
    console.error("Import error:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Import failed",
        success: false,
      },
      { status: 500 },
    );
  }
}

/** Tells the two backup formats apart without using up the stream. */
async function startsWithObject(input: Readable): Promise<boolean> {
  await once(input, "readable");
  const head: unknown = input.read();
  if (!(head instanceof Uint8Array)) return false;
  input.unshift(head);
  return new TextDecoder().decode(head).trimStart().startsWith("{");
}

/**
 * Saves a play, without its link to an item or user that isn't in the database.
 * Returns false when it was there already. A play that was saved without a link
 * gets it then, so importing again after the first sync has finished helps.
 */
async function saveSession(session: NewSession): Promise<boolean> {
  const [saved] = await db
    .insert(sessions)
    .values({
      ...session,
      itemId: sql`(select ${items.id} from ${items} where ${items.serverId} = ${session.serverId} and ${items.id} = ${session.itemId ?? null})`,
      userId: sql`(select ${users.id} from ${users} where ${users.serverId} = ${session.serverId} and ${users.id} = ${session.userId ?? null})`,
    })
    .onConflictDoUpdate({
      target: sessions.id,
      set: {
        itemId: sql`coalesce(${sessions.itemId}, excluded.item_id)`,
        userId: sql`coalesce(${sessions.userId}, excluded.user_id)`,
      },
      setWhere: and(
        sql`${sessions.serverId} = excluded.server_id`,
        or(
          and(isNull(sessions.itemId), sql`excluded.item_id is not null`),
          and(isNull(sessions.userId), sql`excluded.user_id is not null`),
        ),
      ),
    })
    .returning({ isNew: sql<boolean>`xmax = 0` });
  return saved?.isNew ?? false;
}

/**
 * Whether the plugin's own export, which holds the same plays, was imported
 * before. The two files agree on everything but the time zone of the start.
 */
async function isInPlaybackReportingImport(
  session: NewSession,
): Promise<boolean> {
  if (!session.startTime || !session.playDuration) return false;
  const maxZoneOffsetMs = 14 * 60 * 60 * 1000;
  const startMs = session.startTime.getTime();
  const [match] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.serverId, session.serverId),
        between(
          sessions.startTime,
          new Date(startMs - maxZoneOffsetMs),
          new Date(startMs + maxZoneOffsetMs),
        ),
        eq(sessions.playDuration, session.playDuration),
        sql`${sessions.rawData}->>'source' = 'playback_reporting'`,
        sql`${sessions.rawData}->'originalData'->>'userId' = ${session.userId ?? null}`,
        sql`${sessions.rawData}->'originalData'->>'itemId' = ${session.itemId ?? null}`,
      ),
    )
    .limit(1);
  return match !== undefined;
}
