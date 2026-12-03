import type { NextConfig } from "next";
import { loadRootEnv } from "./src/lib/root-env";

// The README keeps one `.env` at the repo root; Next itself only reads apps/web.
loadRootEnv();

const nextConfig: NextConfig = {
  async headers() {
    // Private deployments are never indexed. The public demo deployment is indexable.
    if (process.env.DEMO_MODE === "true") return [];
    return [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }];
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
