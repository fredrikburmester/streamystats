import "server-only";

import { cacheLife } from "next/cache";

/**
 * Keep what is cached for a viewer short-lived. What they may see can change at
 * any time in Jellyfin, and nothing tells this cache when it does. Call it in
 * every cached function that takes a viewer: of several cacheLife calls in one
 * function, Next.js uses the shortest. Admins have no viewer.
 */
export function cacheLifeForViewer(viewerUserId: string | undefined): void {
  if (viewerUserId !== undefined) cacheLife({ revalidate: 300, expire: 900 });
}
