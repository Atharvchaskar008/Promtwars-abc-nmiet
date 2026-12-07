import { Router } from 'express';
import { createLimiter } from '../access/ratelimit.js';
import { openCors } from '../cors.js';
import { revokeByToken } from './grants.js';
import { loadOAuthServer, oauthError } from './http.js';

/**
 * `POST /oauth/:id/revoke` (RFC 7009): revokes the connection behind an access or refresh
 * token. Always answers 200 for a well-formed request, so it reveals nothing about tokens.
 * @param {{ store: object, config: object, clock: { now(): number } }} deps
 * @returns {import('express').Router}
 */
export function revokeRouter({ store, config, clock }) {
  const router = Router();
  const limit = createLimiter(config.rateLimits.oauthToken, { format: 'oauth' });
  router.use('/oauth/:id/revoke', openCors);
  router.post('/oauth/:id/revoke', limit, loadOAuthServer(store), (req, res) => {
    const token = req.body?.token;
    if (typeof token !== 'string' || !token) {
      return oauthError(res, 400, 'invalid_request', 'token is required');
    }
    const now = clock.now();
    const grant = revokeByToken(req.server, token, { pepper: config.keyPepper, now });
    if (grant) {
      req.server.audit.append({
        at: now,
        type: 'oauth_grant_revoked',
        actor: { kind: 'app', label: grant.clientName },
        details: { app: grant.clientName, holder: grant.user.email ?? 'owner', by: 'app' },
      });
    }
    return res.set('Cache-Control', 'no-store').status(200).end();
  });
  return router;
}
