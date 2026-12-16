import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The development badge sits in the bottom left corner, on top of the Home tab.
  devIndicators: false,
  // Headers every response carries. The app is never meant to be framed by another site.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      // The service worker (reminders) is always fetched fresh, so a change to it arrives.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
    ];
  },
  // "Flat" used to be a hub for dinner, shopping and the rest. Each of those is a tile on
  // Home now, so an old link or bookmark lands there.
  async redirects() {
    return [{ source: "/flat", destination: "/home", permanent: false }];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
