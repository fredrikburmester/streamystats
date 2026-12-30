import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import {
  type ImportState,
  importFromPlaybackReporting,
} from "@/lib/importPlaybackReporting";

const fail = (message: string, status = 400) =>
  NextResponse.json<ImportState>({ type: "error", message }, { status });

// Not a server action: those pass through proxy.ts, and Next.js cuts a request
// body off at 10 MB there, whatever serverActions.bodySizeLimit says.
export async function POST(req: NextRequest) {
  const serverId = Number(req.nextUrl.searchParams.get("serverId"));
  if (!Number.isInteger(serverId) || serverId <= 0) {
    return fail("Invalid server ID");
  }

  const { error } = await requireAdmin(serverId);
  if (error) return error;

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const timeZone = formData.get("timeZone");
    if (!(file instanceof File)) return fail("File is required");
    if (typeof timeZone !== "string") return fail("Time zone is required");

    const result = await importFromPlaybackReporting({
      serverId,
      file,
      timeZone,
    });
    return NextResponse.json(result, {
      status: result.type === "error" ? 400 : 200,
    });
  } catch (error) {
    console.error("Playback Reporting import error:", error);
    return fail(error instanceof Error ? error.message : "Import failed", 500);
  }
}
