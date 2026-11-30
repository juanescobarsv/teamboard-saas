import { setLogSink } from "@/lib/logger";

/** stdout is the MCP protocol channel on stdio; the invocation log must go to stderr. */
export function routeLogsToStderr(): void {
  setLogSink((line) => {
    process.stderr.write(`${line}\n`);
  });
}
