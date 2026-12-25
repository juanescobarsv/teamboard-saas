import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/** Only the public demo is indexable, the same rule as the X-Robots-Tag header in next.config.ts. */
export default function robots(): MetadataRoute.Robots {
  if (process.env.DEMO_MODE !== "true") return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
