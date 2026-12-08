import { Router } from 'express';
import { z } from 'zod';
import { createLimiter } from '../access/ratelimit.js';
import { openCors } from '../cors.js';
import { plainText } from '../text.js';
import { loadOAuthServer, oauthError } from './http.js';
import { redirectUriProblem } from './redirect-uri.js';
import { addClient } from './store.js';

const GRANT_TYPES = ['authorization_code', 'refresh_token'];

/**
 * RFC 7591 client metadata we act on. Other fields (logo_uri, scope…) are ignored. Apps often
 * list grant and response types this server does not offer (for example `client_credentials`);
 * RFC 7591 lets the server drop those, so only the supported values are kept.
 */
const RegistrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(5),
  client_name: z.string().max(500).optional(),
  grant_types: z.array(z.string().max(200)).min(1).max(20).optional(),
  response_types: z.array(z.string().max(100)).min(1).max(10).optional(),
  token_endpoint_auth_method: z.string().max(100).optional(),
});

/**
 * Validates registration metadata. Public clients only: a requested secret-based method is
 * replaced with `none` (RFC 7591 lets the server replace values), and PKCE does the rest.
 * @param {unknown} body
 * @returns {{ ok: true, metadata: object } | { ok: false, error: string, description: string }}
 */
export function parseRegistration(body) {
  const parsed = RegistrationSchema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue.path.join('.') || 'body';
    return {
      ok: false,
      error: field.startsWith('redirect_uris') ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      description: `${field}: ${issue.message}`,
    };
  }
  const { redirect_uris, client_name, grant_types, response_types } = parsed.data;
  const grants = grant_types ? GRANT_TYPES.filter((g) => grant_types.includes(g)) : GRANT_TYPES;
  if (grants.length === 0) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: `grant_types: none of them is supported; use ${GRANT_TYPES.join(' or ')}`,
    };
  }
  if (response_types && !response_types.includes('code')) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: 'response_types: only "code" is supported',
    };
  }
  for (const [i, uri] of redirect_uris.entries()) {
    const problem = redirectUriProblem(uri);
    if (problem) {
      return {
        ok: false,
        error: 'invalid_redirect_uri',
        description: `redirect_uris.${i} ${problem}`,
      };
    }
  }
  return {
    ok: true,
    metadata: {
      client_name: plainText(client_name, 64) || 'Unnamed app',
      redirect_uris: [...new Set(redirect_uris)],
      grant_types: [...grants],
      response_types: ['code'],
    },
  };
}

/**
 * `POST /oauth/:id/register`: Dynamic Client Registration (RFC 7591) for public clients.
 * @param {{ store: object, config: object, clock: { now(): number } }} deps
 * @returns {import('express').Router}
 */
export function registerRouter({ store, config, clock }) {
  const router = Router();
  const limit = createLimiter(config.rateLimits.oauthRegister, { format: 'oauth' });
  router.use('/oauth/:id/register', openCors);
  router.post('/oauth/:id/register', limit, loadOAuthServer(store), (req, res) => {
    const parsed = parseRegistration(req.body);
    if (!parsed.ok) return oauthError(res, 400, parsed.error, parsed.description);
    const client = addClient(req.server, parsed.metadata, {
      now: clock.now(),
      limits: config.limits,
    });
    if (!client) {
      return oauthError(
        res,
        400,
        'invalid_client_metadata',
        'This server has too many connected apps',
      );
    }
    return res.status(201).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(client);
  });
  return router;
}
