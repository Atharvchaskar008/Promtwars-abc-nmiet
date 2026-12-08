import { Router } from 'express';
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createLimiter, keyByCredential, keyByIp } from '../access/ratelimit.js';
import { resolveCredential } from '../access/resolve.js';
import { publicEndpointScope } from '../access/scopes.js';
import { APP } from '../config.js';
import { captureNotices } from '../logger.js';
import { OAUTH_SCOPES, oauthUrls } from '../oauth/metadata.js';
import { SERVER_ID } from '../store/memory-store.js';
import { todayIn } from '../time.js';
import { buildMcpServer } from './build-server.js';

const rpcError = (code, message) => ({ jsonrpc: '2.0', error: { code, message }, id: null });
const PUBLIC_ACTOR = Object.freeze({ kind: 'public', label: 'anonymous' });

/**
 * `WWW-Authenticate` challenge pointing AI apps at the server's protected resource metadata.
 * It names both scopes: AI apps request what the challenge names, and the token they get is
 * capped by the person's role (staff members get read only).
 * @param {string} baseUrl
 * @param {string} serverId
 * @param {boolean} invalid true when a credential was sent but rejected
 * @returns {string}
 */
export function bearerChallenge(baseUrl, serverId, invalid) {
  const parts = [
    `resource_metadata="${oauthUrls(baseUrl, serverId).resourceMetadata}"`,
    `scope="${OAUTH_SCOPES.join(' ')}"`,
  ];
  if (invalid) parts.push('error="invalid_token"');
  return `Bearer ${parts.join(', ')}`;
}

/**
 * Serves 2025-era (claim-less) MCP requests statelessly with one JSON body per request, never an
 * event stream. Proxies and tunnels that buffer or drop event streams then still work. A fresh
 * MCP server and transport per request, closed once the answer is built.
 * @param {(ctx: object) => Promise<object> | object} factory builds the MCP server for a request
 * @returns {(request: Request, options?: { authInfo?: object, parsedBody?: unknown }) => Promise<Response>}
 */
export function jsonLegacyHandler(factory) {
  return async (request, options = {}) => {
    const product = await factory({
      era: 'legacy',
      authInfo: options.authInfo,
      requestInfo: request,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await product.connect(transport);
      return await transport.handleRequest(request, {
        authInfo: options.authInfo,
        parsedBody: options.parsedBody,
      });
    } finally {
      transport.close().catch(() => {});
      product.close().catch(() => {});
    }
  };
}

/**
 * MCP over Streamable HTTP (stateless, every answer a single JSON body):
 * - `POST /mcp/:serverId`: authenticated; rate limited per credential; a fresh MCP server per
 *   request holding only the tools the caller's scope allows.
 * - `POST /mcp/:serverId/public`: anonymous and read-only, public mode only; public tools;
 *   rate limited per address.
 * GET and DELETE answer 405.
 * @param {{ store: object, config: object, clock: { now(): number }, logger: object }} deps
 * @returns {import('express').Router}
 */
export function mcpRouter({ store, config, clock, logger }) {
  const router = Router();
  const mcpClock = { now: () => clock.now(), today: () => todayIn(clock.now(), APP.timeZone) };
  const onError = (error, tool) => logger.error('tool failed', { tool, message: error.message });
  const factory = ({ authInfo }) => buildMcpServer({ ...authInfo.extra, clock: mcpClock, onError });
  // The SDK notes once that JSON answers drop mid-call notifications; that is the intent here.
  const modern = captureNotices(logger, () =>
    createMcpHandler(factory, {
      legacy: 'reject',
      responseMode: 'json',
      onerror: (error) => logger.warn('mcp request rejected', { message: error.message }),
    }),
  );
  const legacy = jsonLegacyHandler(factory);
  const handler = {
    fetch: async (request, options) =>
      (await isLegacyRequest(request, options?.parsedBody))
        ? legacy(request, options)
        : modern.fetch(request, options),
  };
  const serve = toNodeHandler(handler, {
    onerror: (error) => logger.error('mcp adapter failed', { message: error.message }),
  });
  const limit = createLimiter(config.rateLimits.mcp, { key: keyByCredential, format: 'mcp' });
  const publicLimit = createLimiter(config.rateLimits.mcp, { key: keyByIp, format: 'mcp' });
  const lookup = (serverId) => (SERVER_ID.test(serverId) ? store.get(serverId) : null);

  const authenticate = (req, res, next) => {
    const server = lookup(req.params.serverId);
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
      extra: {
        server,
        scope: credential.scope,
        actor: credential.actor,
        credential: { id: credential.id, uid: credential.uid },
      },
    };
    return next();
  };

  const anonymous = (req, res, next) => {
    const server = lookup(req.params.serverId);
    const scope = server ? publicEndpointScope(server) : null;
    if (!scope) return res.status(404).json(rpcError(-32001, 'This server has no public endpoint'));
    req.auth = {
      token: 'public',
      clientId: 'public',
      scopes: [scope],
      extra: { server, scope, actor: PUBLIC_ACTOR },
    };
    return next();
  };

  const notAllowed = (_req, res) => {
    res.set('Allow', 'POST').status(405).json(rpcError(-32000, 'Method not allowed. Use POST.'));
  };
  router.post('/mcp/:serverId', authenticate, limit, (req, res) => serve(req, res, req.body));
  router.post('/mcp/:serverId/public', anonymous, publicLimit, (req, res) =>
    serve(req, res, req.body),
  );
  router.all('/mcp/:serverId', notAllowed);
  router.all('/mcp/:serverId/public', notAllowed);
  return router;
}
