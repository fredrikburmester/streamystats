import "server-only";

import { redirect } from "next/navigation";
import { getSession } from "./session";

/**
 * proxy.ts already turns these visitors away by path. Pages that show other
 * people's data check again themselves, before they query anything, so a path
 * missing from the lists there can't open them. A layout is no place for it:
 * Next.js can render a page without running its layout again.
 */
export async function requirePageAdmin(serverId: number): Promise<void> {
  const session = await getSession();
  if (!session?.isAdmin || session.serverId !== serverId) {
    redirect("/not-found");
  }
}

export async function requirePageSelfOrAdmin({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<void> {
  const session = await getSession();
  if (
    !session ||
    session.serverId !== serverId ||
    (!session.isAdmin && session.id !== userId)
  ) {
    redirect("/not-found");
  }
}
