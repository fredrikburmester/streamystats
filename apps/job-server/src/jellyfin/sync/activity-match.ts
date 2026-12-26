// Jellyfin returns activity ids as integers at runtime, even though JellyfinActivity types them as strings.
export function findActivityIndex(
  activities: ReadonlyArray<{ Id: string | number }>,
  id: string
): number {
  return activities.findIndex((activity) => String(activity.Id) === id);
}
