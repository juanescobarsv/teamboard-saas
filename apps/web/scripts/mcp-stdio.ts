import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getDb } from "../src/db/client";
import { loadRootEnv } from "../src/lib/root-env";
import { LAUNCH_TOKEN_ENV, bindFromLaunchToken } from "../src/server/mcp/launch";
import { routeLogsToStderr } from "../src/server/mcp/stdio-logs";
import { createTeamboardMcp } from "../src/server/mcp/server";

/** Local stdio MCP server; the organization comes from the verified launch token, not from tools. */
async function main() {
  routeLogsToStderr();
  loadRootEnv();
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required");
  const ctx = await bindFromLaunchToken(process.env[LAUNCH_TOKEN_ENV], { db: getDb(), secret });
  await createTeamboardMcp(ctx).server.connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
