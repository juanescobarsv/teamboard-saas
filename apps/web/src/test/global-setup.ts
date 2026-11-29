import { loadRootEnv } from "@/lib/root-env";
import { buildTemplate, dropDatabase } from "./db-harness";

let template: string | undefined;

export async function setup(): Promise<void> {
  loadRootEnv();
  // Tests must never see the Neon URLs that .env carries; workers inherit this environment.
  delete process.env.DATABASE_URL;
  delete process.env.DATABASE_URL_APP;
  const testUrl = process.env.DATABASE_URL_TEST;
  if (!testUrl) {
    if (process.env.CI) throw new Error("DATABASE_URL_TEST is required in CI");
    console.warn("DATABASE_URL_TEST not set: database integration tests are skipped");
    return;
  }
  template = await buildTemplate(testUrl);
  // Workers are forked after global setup and inherit this.
  process.env.TB_TEMPLATE_DB = template;
}

export async function teardown(): Promise<void> {
  const testUrl = process.env.DATABASE_URL_TEST;
  if (testUrl && template) await dropDatabase(testUrl, template);
}
