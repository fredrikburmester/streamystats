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
    // Broad remote patterns are required because Jellyfin servers are
    // self-hosted at arbitrary domains/IPs. The Next.js image optimizer
    // proxies album art and backdrops from whichever Jellyfin host the
    // user has configured, so we cannot restrict to a fixed allowlist.
    remotePatterns: [
      {
        protocol: "http",
        hostname: "*",
      },
      {
        protocol: "https",
        hostname: "*",
      },
    ],
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "500mb",
    },
  },
};

export default nextConfig;
