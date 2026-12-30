/**
 * How many times something was watched, from plays that may be parts of one
 * viewing: stopped and resumed, broken off and restarted, or reopened at the
 * credits. Each viewing has a play that reached the end, and takes about the
 * runtime in all.
 */
export function countWatches({
  finishedPlays,
  watchTimeSeconds,
  runtimeSeconds,
}: {
  finishedPlays: number;
  watchTimeSeconds: number;
  runtimeSeconds: number;
}): number {
  if (runtimeSeconds <= 0 || finishedPlays === 0) return finishedPlays;
  const fullRuntimes = Math.round(watchTimeSeconds / runtimeSeconds);
  return Math.min(finishedPlays, Math.max(1, fullRuntimes));
}
