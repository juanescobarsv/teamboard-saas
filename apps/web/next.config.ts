import type { NextConfig } from "next";
import { loadRootEnv } from "./src/lib/root-env";

// The README keeps one `.env` at the repo root; Next itself only reads apps/web.
loadRootEnv();

const nextConfig: NextConfig = {
  async headers() {
    // The repo and deployments are private; never let a crawler index any response.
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
