/**
 * Next.js only runs a server action when the page's Origin has the host the
 * request was sent to. Behind a reverse proxy that passes on its own inner
 * address as X-Forwarded-Host the two never match, so nobody can sign in.
 * PUBLIC_URL names the address people open. Requests from a page at exactly
 * that address, which the browser vouches for in Origin, then count as sent
 * there. Without PUBLIC_URL, or from any other origin, nothing changes.
 */
export function withPublicHost({
  headers,
  publicUrl,
}: {
  headers: Headers;
  publicUrl: string | undefined;
}): Headers {
  const address = parsePublicUrl(publicUrl);
  if (!address || headers.get("origin") !== address.origin) return headers;
  const forwarded = new Headers(headers);
  forwarded.set("x-forwarded-host", address.host);
  return forwarded;
}

export function parsePublicUrl(value: string | undefined): URL | null {
  if (!value?.trim() || !URL.canParse(value.trim())) return null;
  const url = new URL(value.trim());
  return url.protocol === "https:" || url.protocol === "http:" ? url : null;
}
