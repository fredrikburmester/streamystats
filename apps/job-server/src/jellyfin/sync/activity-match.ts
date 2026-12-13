/**
 * Jellyfin returns ActivityLogEntry.Id as a number, while we store it as text.
 * Compare as strings so a stored "30305" matches the API's 30305.
 */
// Jellyfin returns activity ids as integers at runtime, even though JellyfinActivity types them as strings.
export function findActivityIndex(
  activities: ReadonlyArray<{ Id: string | number }>,
  id: string
): number {
  return activities.findIndex((activity) => String(activity.Id) === id);
}
