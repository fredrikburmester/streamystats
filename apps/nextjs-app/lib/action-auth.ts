import "server-only";

import { getSession, type SessionUser } from "./session";

/**
 * Server actions are public HTTP endpoints: whoever is signed in can call one
 * directly with any arguments, whatever page it was written for. Every action
 * that takes a server ID starts with one of these.
 */
export async function requireActionSession(
  serverId: number | string,
): Promise<SessionUser> {
  // Arguments come from the caller, so their type can't be trusted either.
  const id =
    typeof serverId === "number" ||
    (typeof serverId === "string" && /^\d+$/.test(serverId))
      ? Number(serverId)
      : Number.NaN;
  const session = await getSession();

  if (!session || !Number.isSafeInteger(id) || session.serverId !== id) {
    throw new Error("Not authorized for this server");
  }
  return session;
}

export async function requireActionAdmin(
  serverId: number | string,
): Promise<SessionUser> {
  const session = await requireActionSession(serverId);
  if (!session.isAdmin) {
    throw new Error("Admin privileges required");
  }
  return session;
}
