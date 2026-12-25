import type { NextConfig } from "next";
import { loadRootEnv } from "./src/lib/root-env";

// The README keeps one `.env` at the repo root; Next itself only reads apps/web.
loadRootEnv();

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Otherwise `next dev` appends an upgrade-reminder block to the tracked AGENTS.md.
  experimental: { agentUpgrade: false },
  async headers() {
    const headers = [
      // No script-src: Next's inline bootstrap would need per-request nonces.
      {
        key: "Content-Security-Policy",
        value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    // Private deployments are never indexed. The public demo deployment is indexable.
    if (process.env.DEMO_MODE !== "true")
      headers.push({ key: "X-Robots-Tag", value: "noindex, nofollow" });
    return [{ source: "/:path*", headers }];
  },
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
