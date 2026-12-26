import { createHash, timingSafeEqual } from "node:crypto";
import type { SessionUser } from "./session";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * The reconnect page also works without a sign-in, since Jellyfin may be
 * unreachable, so the stored API key is accepted in place of an admin session.
 */
export function canUpdateConnection({
  session,
  serverId,
  storedApiKey,
  submittedApiKey,
}: {
  session: SessionUser | null;
  serverId: number;
  storedApiKey: string | null | undefined;
  submittedApiKey: string;
}): boolean {
  if (session?.isAdmin === true && session.serverId === serverId) return true;
  if (!storedApiKey) return false;
  return timingSafeEqual(digest(storedApiKey), digest(submittedApiKey));
}
