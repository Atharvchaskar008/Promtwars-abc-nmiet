import { Router } from 'express';
import { z } from 'zod';
import { issueInternalToken, revokeInternalToken } from '../access/internal-token.js';
import { callableTool } from '../access/scopes.js';
import { loadServer, requireOwner, scopeForRole } from '../auth/roles.js';
import { APP } from '../config.js';
import { errors, parseOrThrow } from '../errors.js';
import { SCOPES } from '../engine/scope.js';
import { callAndAudit } from '../mcp/build-server.js';
import { todayIn } from '../time.js';

const PROTOCOL_VERSION = '2025-11-25';
const PROBE_TIMEOUT_MS = 5_000;

const RunSchema = z
  .object({ as: z.enum(SCOPES), args: z.record(z.string(), z.unknown()).default({}) })
  .strict();

/**
 * Calls an MCP URL the way an AI app would: `tools/list`, then `about_server`.
 * @param {string} url
 * @param {string} token bearer credential
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ reachable: boolean, toolCount?: number, sample?: string[], call?: object, error?: string, latencyMs: number }>}
 */
export async function probeMcp(url, token, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const started = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const rpc = async (id, method, params) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Protocol-Version': PROTOCOL_VERSION,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal,
    });
    if (!res.ok) throw new Error(`The MCP URL answered ${res.status}`);
    const text = await res.text();
    const sse = /^data: (.*)$/m.exec(text);
    const body = JSON.parse(sse ? sse[1] : text);
    if (body.error) throw new Error(body.error.message);
    return body.result;
  };
  const latencyMs = () => Math.round(performance.now() - started);
  try {
    const { tools } = await rpc(1, 'tools/list', {});
    const about = await rpc(2, 'tools/call', { name: 'about_server', arguments: {} });
    return {
      reachable: true,
      toolCount: tools.length,
      sample: tools.slice(0, 5).map((t) => t.name),
      call: { tool: 'about_server', ok: !about.isError },
      latencyMs: latencyMs(),
    };
  } catch (error) {
    return { reachable: false, error: error.message, latencyMs: latencyMs() };
  }
}

/**
 * "Test my server" and the tool tester:
 * - `POST /api/servers/:id/test` (owner or member): a real HTTP call to the server's own MCP
 *   URL over loopback, with an internal 60-second token that is never returned.
 * - `POST /api/servers/:id/tools/:tool/run` (owner): `{ as, args }` returns exactly what that
 *   audience would get from the tool.
 * @param {{ store: object, config: object, clock: { now(): number }, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function testToolsRouter({ store, config, clock, auth }) {
  const router = Router();
  const member = [auth, loadServer(store)];

  router.post('/api/servers/:id/test', ...member, async (req, res) => {
    const { server } = req;
    const scope = scopeForRole(req.role);
    const token = issueInternalToken(
      server,
      { scope, label: `${req.user.email ?? 'guest owner'} · connection test`, uid: req.user.uid },
      { pepper: config.keyPepper, now: clock.now(), ttlMs: config.limits.internalTokenTtlMs },
    );
    const port = req.socket.localPort ?? config.port;
    const url = `http://127.0.0.1:${port}/mcp/${server.id}`;
    try {
      const result = await probeMcp(url, token);
      res.set('Cache-Control', 'no-store').json({ scope, ...result });
    } finally {
      revokeInternalToken(server, token, config.keyPepper);
    }
  });

  router.post('/api/servers/:id/tools/:tool/run', ...member, requireOwner, async (req, res) => {
    const { server } = req;
    const input = parseOrThrow(
      RunSchema,
      req.body ?? {},
      'Send { "as": "public" | "staff" | "editor", "args": { … } }',
    );
    const tool = callableTool(server, req.params.tool, input.as);
    if (!tool) throw errors.notFound(`"${req.params.tool}" is not available to ${input.as}`);
    const now = clock.now();
    const result = await callAndAudit({
      server,
      tool,
      args: input.args,
      scope: input.as,
      actor: {
        kind: 'owner',
        label: `${req.user.email ?? 'guest owner'} · tool tester as ${input.as}`,
      },
      credential: { id: `tester:${req.user.uid}`, uid: req.user.uid },
      now,
      today: todayIn(now, APP.timeZone),
    });
    res.set('Cache-Control', 'no-store').json({
      tool: tool.name,
      as: input.as,
      isError: Boolean(result.isError),
      result: result.structuredContent ?? null,
      text: result.content[0].text,
    });
  });

  return router;
}
