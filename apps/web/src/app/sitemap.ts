import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

/** The signed-out pages; everything else needs a session. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/sign-in", "/sign-up"].map((path) => ({ url: `${siteUrl()}${path}` }));
}
