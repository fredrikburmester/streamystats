/**
 * Jellyfin's IDs are GUIDs, with or without dashes. Check one that comes from
 * a caller before it goes into the path of a Jellyfin URL, where anything else
 * could name another endpoint.
 */
export function isJellyfinId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f-]{32,36}$/i.test(id);
}
