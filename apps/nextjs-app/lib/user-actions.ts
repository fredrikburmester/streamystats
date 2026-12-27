"use server";

import type { User } from "@streamystats/database";
import { requireActionSession } from "./action-auth";
import { getUserById } from "./db/users";
import { destroySession, getSession } from "./session";

export async function logoutAction(): Promise<void> {
  await destroySession();
}

export async function getCurrentUserAction(): Promise<User | null> {
  const session = await getSession();
  if (!session) return null;
  return await getUserById({
    userId: session.id,
    serverId: session.serverId,
  });
}

/** Name for the breadcrumbs; only admins can look up someone else's. */
export async function getUserNameAction({
  userId,
  serverId,
}: {
  userId: string;
  serverId: number | string;
}): Promise<string | null> {
  const session = await requireActionSession(serverId);
  if (!session.isAdmin && session.id !== userId) return null;
  const user = await getUserById({ userId, serverId: session.serverId });
  return user?.name ?? null;
}
