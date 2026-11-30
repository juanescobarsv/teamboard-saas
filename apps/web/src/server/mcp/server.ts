import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import type { OrgContext } from "@/server/auth/org-context";
import { MCP_TOOLS, MCP_TOOL_NAMES, type McpToolName } from "@/server/endpoints/mcp";
import { ToolCallRecorder } from "./recorder";

export type ToolOutcome =
  { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

export type TeamboardMcp = {
  /** Connect to any transport (stdio, in-memory, streamable HTTP). */
  server: McpServer;
  recorder: ToolCallRecorder;
  toolNames: readonly McpToolName[];
  /** In-process call, same path as the server: validation, permission, tenant transaction. */
  callTool(name: string, args?: unknown): Promise<ToolOutcome>;
};

const isToolName = (name: string): name is McpToolName =>
  (MCP_TOOL_NAMES as string[]).includes(name);

/**
 * One read-only MCP server bound to `ctx` for its whole life. The context is captured here, by
 * closure: no tool input names an organization or user, and an unknown key in the arguments is
 * rejected. Build one per agent run from the session's context, never from model output.
 */
export function createTeamboardMcp(
  ctx: OrgContext,
  opts: { recorder?: ToolCallRecorder } = {},
): TeamboardMcp {
  const recorder = opts.recorder ?? new ToolCallRecorder();

  async function callTool(name: string, args: unknown = {}): Promise<ToolOutcome> {
    const outcome: ToolOutcome = isToolName(name)
      ? await MCP_TOOLS[name].endpoint.run(ctx, args)
      : { ok: false, error: { code: "not_found", message: `unknown tool ${name}` } };
    recorder.record({
      tool: name,
      args,
      ok: outcome.ok,
      errorCode: outcome.ok ? undefined : outcome.error.code,
      result: outcome.ok ? outcome.data : outcome.error,
    });
    return outcome;
  }

  const server = new McpServer({ name: "teamboard", version: "1.0.0" });
  for (const name of MCP_TOOL_NAMES) {
    const tool = MCP_TOOLS[name];
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input as z.ZodObject,
        outputSchema: tool.output as z.ZodObject,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async (args: unknown) => {
        const out = await callTool(name, args);
        if (!out.ok) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify({ error: out.error }) }],
          };
        }
        return {
          content: [{ type: "text" as const, text: JSON.stringify(out.data) }],
          structuredContent: out.data as Record<string, unknown>,
        };
      },
    );
  }

  return { server, recorder, toolNames: MCP_TOOL_NAMES, callTool };
}
