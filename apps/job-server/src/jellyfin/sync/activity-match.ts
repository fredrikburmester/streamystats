import type { JellyfinActivity } from "../client";

/**
 * Jellyfin returns ActivityLogEntry.Id as a number, while we store it as text.
 * Compare as strings so a stored "30305" matches the API's 30305.
 */
export function findActivityIndex(
  activities: Pick<JellyfinActivity, "Id">[],
  id: string
): number {
  return activities.findIndex((activity) => String(activity.Id) === id);
}
