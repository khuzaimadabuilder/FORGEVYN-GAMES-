import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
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
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          // Force browsers to pick up the clean push worker quickly instead of
          // keeping a cached worker that imported third-party ad code.
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Even if an old worker survives on a device, it cannot importScripts
          // from a third-party ad domain.
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'",
          },
        ],
      },
      {
        // Feed route only: allow Monetag Vignette (zone 12619445) script,
        // frame and worker loading without touching /sw.js headers above.
        source: "/",
        headers: [
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://n6wxm.com https://challenges.cloudflare.com https://static.cloudflareinsights.com",
              "frame-src 'self' blob: https://n6wxm.com https://challenges.cloudflare.com",
              "worker-src 'self' blob: https://n6wxm.com",
              "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://n6wxm.com https://my.rtmark.net https://ldrws.com https://aichouphaugn.com https://challenges.cloudflare.com",
              "img-src 'self' data: blob: https://n6wxm.com https://my.rtmark.net https://ldrws.com https://aichouphaugn.com https://*.supabase.co",
              "style-src 'self' 'unsafe-inline' https://n6wxm.com",
              "font-src 'self' data: https://fonts.gstatic.com",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
