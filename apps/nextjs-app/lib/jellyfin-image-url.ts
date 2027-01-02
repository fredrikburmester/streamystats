const IMAGE_PATH =
  /^\/+(?:Items\/[0-9a-zA-Z-]+\/Images\/[A-Za-z]+(?:\/\d+)?|UserImage)$/;

/**
 * Whether a URL is an image on the given Jellyfin server, at either of its
 * addresses. The image optimizer fetches whatever it is asked for from our own
 * network, so it may only be asked for these.
 */
export function isJellyfinImageUrl({
  imageUrl,
  server,
}: {
  imageUrl: string;
  server: { url: string; internalUrl?: string | null };
}): boolean {
  if (!URL.canParse(imageUrl)) return false;
  const image = new URL(imageUrl);

  return [server.internalUrl, server.url].some((address) => {
    if (!address || !URL.canParse(address)) return false;
    const base = new URL(address);
    const basePath = base.pathname.replace(/\/+$/, "");
    return (
      image.origin === base.origin &&
      image.pathname.startsWith(basePath) &&
      IMAGE_PATH.test(image.pathname.slice(basePath.length))
    );
  });
}
