/**
 * A search box writes its text to the URL, and the URL can also change by
 * itself: a link from global search, or back and forward. Only that second
 * kind should change what the box says, or it would undo what is being typed.
 *
 * `sent` holds the texts the box wrote that the URL hasn't shown yet, oldest
 * first. One that shows up makes those before it moot.
 */
export function readUrlSearch({
  current,
  sent,
}: {
  current: string;
  sent: string[];
}): { isOwn: boolean; sent: string[] } {
  const position = sent.indexOf(current);
  return position === -1
    ? { isOwn: false, sent: [] }
    : { isOwn: true, sent: sent.slice(position + 1) };
}
