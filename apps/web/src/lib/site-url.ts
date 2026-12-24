/** Public origin of this deployment, for metadata, robots.txt and sitemap.xml. */
export function siteUrl(): string {
  const raw = process.env.BETTER_AUTH_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!raw) return "http://localhost:3000";
  return (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/+$/, "");
}
