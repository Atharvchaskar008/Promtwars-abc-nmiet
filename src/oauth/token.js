import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { createLimiter } from '../access/ratelimit.js';
import { openCors } from '../cors.js';
import { redeemCode, refreshGrant } from './grants.js';
import { loadOAuthServer, oauthError } from './http.js';
import { findClient } from './store.js';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/**
 * Reads the client id from the body or, for clients that send it that way, from HTTP Basic
 * credentials with an empty secret.
 * @param {import('express').Request} req
 * @returns {string | undefined}
 */
export function clientIdOf(req) {
  if (typeof req.body?.client_id === 'string') return req.body.client_id;
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(req.get('authorization') ?? '');
  if (!basic) return undefined;
  const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  try {
    return decodeURIComponent(colon === -1 ? decoded : decoded.slice(0, colon)) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * `POST /oauth/:id/token` (form-encoded or JSON): `authorization_code` with PKCE, and
 * `refresh_token` with rotation. Answers in OAuth format and is never cached.
 * @param {{ store: object, config: object, clock: { now(): number } }} deps
 * @returns {import('express').Router}
 */
export function tokenRouter({ store, config, clock }) {
  const router = Router();
  const limit = createLimiter(config.rateLimits.oauthToken, { format: 'oauth' });
  router.use('/oauth/:id/token', openCors);
  router.post('/oauth/:id/token', limit, loadOAuthServer(store), (req, res) => {
    const { server } = req;
    const body = req.body ?? {};
    const text = (name) => (typeof body[name] === 'string' && body[name] ? body[name] : undefined);
    const options = { pepper: config.keyPepper, now: clock.now(), limits: config.limits };
    const clientId = clientIdOf(req);
    const grantType = text('grant_type');
    if (!grantType) return oauthError(res, 400, 'invalid_request', 'grant_type is required');
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
      return oauthError(
        res,
        400,
        'unsupported_grant_type',
        `grant_type ${grantType} is not supported`,
      );
    }
    if (!findClient(server, clientId)) {
      return oauthError(res, 401, 'invalid_client', 'Unknown client_id for this server');
    }

    let result;
    if (grantType === 'authorization_code') {
      const [code, redirectUri, verifier] = ['code', 'redirect_uri', 'code_verifier'].map(text);
      if (!code || !redirectUri || !verifier) {
        return oauthError(
          res,
          400,
          'invalid_request',
          'code, redirect_uri and code_verifier are required',
        );
      }
      result = redeemCode(
        server,
        { code, clientId, redirectUri, verifier, resource: text('resource') },
        options,
      );
      if (result.ok) {
        server.audit.append({
          at: options.now,
          type: 'oauth_grant_created',
          actor: actorFromUser(result.grant.user, result.role),
          details: { app: result.grant.clientName, scope: result.tokens.scope },
        });
      }
    } else {
      const refreshToken = text('refresh_token');
      if (!refreshToken) {
        return oauthError(res, 400, 'invalid_request', 'refresh_token is required');
      }
      result = refreshGrant(server, { refreshToken, clientId }, options);
    }
    if (!result.ok) return oauthError(res, 400, result.error, result.description);
    return res.set(NO_STORE).json(result.tokens);
  });
  return router;
}
