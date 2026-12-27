/**
 * Whether a request to a page may go on to Next.js as far as server functions
 * are concerned. Next.js registers "use cache" functions in the same manifest
 * as server actions and runs either when a request names its ID. The cached
 * ones can't read the session, so they can't check who is asking and must only
 * ever be called by our own server code.
 *
 * The top bit of an ID's first byte marks a "use cache" function. Pages take
 * no other POSTs than the ones React sends with a next-action header; without
 * it the ID would be hidden in the form body.
 */
export function isAllowedServerFunctionRequest({
  method,
  actionId,
}: {
  method: string;
  actionId: string | null;
}): boolean {
  if (actionId !== null) return /^[0-7][0-9a-f]{41}$/i.test(actionId);
  return method !== "POST";
}
