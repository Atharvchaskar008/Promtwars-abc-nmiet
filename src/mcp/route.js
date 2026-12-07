import { Router } from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createLimiter, keyByCredential } from '../access/ratelimit.js';
import { resolveCredential } from '../access/resolve.js';
import { APP } from '../config.js';
import { SERVER_ID } from '../store/memory-store.js';
import { todayIn } from '../time.js';
import { buildMcpServer } from './build-server.js';

const rpcError = (code, message) => ({ jsonrpc: '2.0', error: { code, message }, id: null });

/**
 * `WWW-Authenticate` challenge pointing AI apps at the server's protected resource metadata.
 * @param {string} baseUrl
 * @param {string} serverId
 * @param {boolean} invalid true when a credential was sent but rejected
 * @returns {string}
 */
export function bearerChallenge(baseUrl, serverId, invalid) {
  const parts = [
    `resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp/${serverId}"`,
    'scope="agentcraft.read"',
  ];
  if (invalid) parts.push('error="invalid_token"');
  return `Bearer ${parts.join(', ')}`;
}

/**
 * The authenticated MCP endpoint `POST /mcp/:serverId` (Streamable HTTP, stateless).
 * Every request is authenticated, rate limited per credential and served by a fresh MCP
 * server holding only the tools the caller's scope allows. GET and DELETE answer 405.
 * @param {{ store: object, config: object, clock: { now(): number }, logger: object }} deps
 * @returns {import('express').Router}
 */
export function mcpRouter({ store, config, clock, logger }) {
  const router = Router();
  const mcpClock = { now: () => clock.now(), today: () => todayIn(clock.now(), APP.timeZone) };
  const onError = (error, tool) => logger.error('tool failed', { tool, message: error.message });
  const handler = createMcpHandler(
    ({ authInfo }) => buildMcpServer({ ...authInfo.extra, clock: mcpClock, onError }),
    { onerror: (error) => logger.warn('mcp request rejected', { message: error.message }) },
  );
  const serve = toNodeHandler(handler, {
    onerror: (error) => logger.error('mcp adapter failed', { message: error.message }),
  });
  const limit = createLimiter(config.rateLimits.mcp, { key: keyByCredential, format: 'mcp' });

  const authenticate = (req, res, next) => {
    const { serverId } = req.params;
    const server = SERVER_ID.test(serverId) ? store.get(serverId) : null;
    if (!server) return res.status(404).json(rpcError(-32001, 'Unknown MCP server'));
    const resolved = resolveCredential(server, req.get('authorization'), {
      pepper: config.keyPepper,
      now: clock.now(),
    });
    if (!resolved.ok) {
      const invalid = resolved.error === 'invalid_token';
      return res
        .status(401)
        .set('WWW-Authenticate', bearerChallenge(config.publicBaseUrl, server.id, invalid))
        .json(
          rpcError(
            -32001,
            invalid
              ? 'The access key or token is invalid, expired or revoked'
              : 'Sign in or send an access key to use this server',
          ),
        );
    }
    const { credential } = resolved;
    store.touch(server);
    req.credential = credential;
    req.auth = {
      token: credential.id,
      clientId: credential.id,
      scopes: [credential.scope],
      extra: { server, scope: credential.scope, actor: credential.actor },
    };
    return next();
  };

  router.post('/mcp/:serverId', authenticate, limit, (req, res) => serve(req, res, req.body));
  router.all('/mcp/:serverId', (_req, res) => {
    res.set('Allow', 'POST').status(405).json(rpcError(-32000, 'Method not allowed. Use POST.'));
  });
  return router;
}
