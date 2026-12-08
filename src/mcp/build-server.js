import { McpServer } from '@modelcontextprotocol/server';
import { summarizeArgs } from '../access/audit.js';
import { listableTools } from '../access/scopes.js';
import { APP } from '../config.js';
import { runTool } from '../engine/envelope.js';
import { serverInstructions } from './instructions.js';

/**
 * Runs one tool call and records it in the server's audit log.
 * @param {{ server: object, tool: object, args: object, scope: string, actor: object, credential?: { id: string, uid: string }, now: number, today: string, onError?: Function }} call
 * @returns {Promise<object>} MCP tool result
 */
export async function callAndAudit({
  server,
  tool,
  args,
  scope,
  actor,
  credential,
  now,
  today,
  onError,
}) {
  const started = performance.now();
  const result = await runTool(server, tool, args, {
    scope,
    actor,
    credential,
    now,
    today,
    onError,
  });
  server.audit.append({
    at: now,
    type: 'tool_call',
    actor,
    details: {
      tool: tool.name,
      scope,
      args: summarizeArgs(server, args ?? {}),
      rows: result.structuredContent?.rows_matched ?? 0,
      ms: Math.round((performance.now() - started) * 10) / 10,
      outcome: result.isError ? 'error' : 'ok',
    },
  });
  return result;
}

/**
 * A fresh MCP server for one request, listing only the tools `scope` allows, with usage
 * instructions and MCP annotations (read-only or non-destructive write, closed world).
 * Tool definitions are built once per manifest by the designer; only this thin wrapper is
 * per request. Descriptions come from templates, never from uploaded text.
 * @param {{ server: object, scope: string, actor: object, credential?: { id: string, uid: string }, clock: { now(): number, today(): string }, onError?: Function }} options
 * @returns {McpServer}
 */
export function buildMcpServer({ server, scope, actor, credential, clock, onError }) {
  const tools = listableTools(server, scope);
  const mcp = new McpServer(
    { name: 'agentcraft', version: APP.version, title: server.name },
    { instructions: serverInstructions(server, { scope, tools }), capabilities: { tools: {} } },
  );
  for (const tool of tools) {
    mcp.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      (args) => {
        const now = clock.now();
        return callAndAudit({
          server,
          tool,
          args,
          scope,
          actor,
          credential,
          now,
          today: clock.today(),
          onError,
        });
      },
    );
  }
  return mcp;
}
