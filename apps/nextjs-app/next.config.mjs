/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
  deploymentId: process.env.DEPLOYMENT_ID,
  cacheComponents: true,
  // Next 16.3 writes agent rule files into the app dir on dev start; the repo
  // keeps its own guidance for coding agents at the root instead.
  agentRules: false,
  images: {
    dangerouslyAllowLocalIP: true,
    // Jellyfin image URLs carry the image's tag, which changes whenever the
    // image does, so a resized copy can be kept for long. The 4-hour default
    // made the server re-fetch and re-resize every poster several times a day.
    minimumCacheTTL: 60 * 60 * 24 * 30,
    // Without a cap Next.js may fill half the free disk, which on a NAS can
    // mean terabytes; posters at a few sizes fit comfortably in 1 GB.
    maximumDiskCacheSize: 1024 * 1024 * 1024,
    // Jellyfin servers are self-hosted, often on a private address, so the
    // host can't be fixed here: proxy.ts only lets images of the visitor's own
    // server through. The paths can be, as a second limit on what is fetched.
    remotePatterns: ["http", "https"].flatMap((protocol) =>
      ["**/Items/*/Images/**", "**/UserImage"].map((pathname) => ({
        protocol,
        hostname: "*",
        pathname,
      })),
    ),
    // No page shows images of our own through the optimizer
    localPatterns: [],
  },
  // Next.js shows proxy.ts a parameter with one of its internal prefixes in
  // place of the plain one, while the optimizer reads the plain one. Nothing
  // sends these for images, so the two never get to disagree on the address.
  rewrites: async () => ({
    beforeFiles: ["nxtPurl", "nxtIurl"].map((key) => ({
      source: "/_next/image",
      has: [{ type: "query", key }],
      destination: "/not-found",
    })),
  }),
  experimental: {
    serverActions: {
      bodySizeLimit: "500mb",
    },
  },
};

export default nextConfig;
