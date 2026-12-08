import { Router } from 'express';
import { createLimiter } from '../access/ratelimit.js';
import { effectiveScope } from '../access/scopes.js';
import { requireUser } from '../auth/require-user.js';
import { roleFor } from '../auth/roles.js';
import { errors } from '../errors.js';
import { SERVER_ID } from '../store/memory-store.js';
import { isMetadataDocumentUrl, resolveMetadataClient } from './cimd.js';
import { oauthUrls } from './metadata.js';
import { redirectMatches } from './redirect-uri.js';
import { oauthScopeString, requestedScope } from './scope.js';
import { addPendingRequest, findClient, findPendingRequest, issueCode } from './store.js';

/** An S256 PKCE challenge: base64url of a SHA-256 digest. */
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const MAX_STATE_CHARS = 1_000;

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A plain error page for authorization requests that must not be redirected (unknown app or
 * redirect address): sending the browser to an unverified address would be an open redirect.
 * @param {string} title
 * @param {string} message
 * @returns {string} HTML
 */
export function errorPage(title, message) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)} · AgentCraft</title>
    <link rel="stylesheet" href="/css/base.css" />
  </head>
  <body>
    <main id="main" class="narrow">
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <p>Go back to your AI app and connect again.</p>
    </main>
  </body>
</html>`;
}

/**
 * Adds query parameters to a redirect URI (null and undefined values are skipped).
 * @param {string} uri
 * @param {Record<string, string | null | undefined>} params
 * @returns {string}
 */
export function withParams(uri, params) {
  const url = new URL(uri);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(name, value);
  }
  return url.href;
}

const hostOf = (uri) => {
  const url = new URL(uri);
  return url.host || url.protocol.slice(0, -1);
};

/**
 * Validates an authorization request in the order OAuth requires: the client and redirect
 * URI first (failures there show a page and never redirect), then everything else (failures
 * redirect back with an error, the state and the issuer).
 * @param {object} server
 * @param {Record<string, unknown>} query
 * @param {{ baseUrl: string }} options
 * @returns {{ page: { status: number, title: string, message: string } } | { redirect: string } | { details: object }}
 */
export function validateAuthorizeRequest(server, query, { baseUrl }) {
  const urls = oauthUrls(baseUrl, server.id);
  const client = findClient(server, query.client_id);
  if (!client) {
    return {
      page: {
        status: 400,
        title: 'Unknown app',
        message: 'This app is not registered with this server.',
      },
    };
  }
  const asked = query.redirect_uri;
  const redirectUri =
    asked === undefined && client.redirect_uris.length === 1
      ? client.redirect_uris[0]
      : typeof asked === 'string' && client.redirect_uris.some((r) => redirectMatches(r, asked))
        ? asked
        : null;
  if (!redirectUri) {
    return {
      page: {
        status: 400,
        title: 'Unknown return address',
        message: 'The app asked to return to an address it did not register.',
      },
    };
  }
  const { state } = query;
  const validState = typeof state === 'string' && state.length <= MAX_STATE_CHARS;
  const fail = (error, description) => ({
    redirect: withParams(redirectUri, {
      error,
      error_description: description,
      state: validState ? state : undefined,
      iss: urls.issuer,
    }),
  });
  if (query.response_type !== 'code') {
    return fail('unsupported_response_type', 'Only response_type=code is supported');
  }
  if (!client.grant_types.includes('authorization_code')) {
    return fail('unauthorized_client', 'This app did not register for authorization codes');
  }
  if (state !== undefined && !validState) return fail('invalid_request', 'state is invalid');
  if (typeof query.code_challenge !== 'string' || !CODE_CHALLENGE.test(query.code_challenge)) {
    return fail('invalid_request', 'A PKCE code_challenge is required');
  }
  if (query.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be S256');
  }
  const scope = requestedScope(query.scope);
  if (!scope) return fail('invalid_scope', 'scope is malformed');
  if (query.resource !== undefined && query.resource !== urls.resource) {
    return fail('invalid_target', `resource must be ${urls.resource}`);
  }
  return {
    details: {
      clientId: client.client_id,
      clientName: client.client_name,
      clientHost: client.metadataUrl ? hostOf(client.metadataUrl) : null,
      redirectUri,
      codeChallenge: query.code_challenge,
      scope,
      state: validState ? state : null,
      resource: urls.resource,
    },
  };
}

/**
 * Why a signed-in person can't approve access, in words they can act on.
 * @param {object} server
 * @param {{ email: string | null, emailVerified: boolean, isGuest: boolean }} user
 * @returns {string}
 */
export function noAccessMessage(server, user) {
  if (server.system) return 'Demo servers have no sign-in. Connect to the public URL instead.';
  if (user.isGuest) {
    return 'A guest session can connect only servers it owns. Sign in with Google and ask the owner to add your email.';
  }
  if (!user.email || !user.emailVerified) {
    return 'Your email address is not verified, so membership can’t be checked. Sign in with Google.';
  }
  return `You don't have access to this server. Ask its owner to add ${user.email}.`;
}

/**
 * The browser side of OAuth:
 * - `GET /oauth/:id/authorize` validates the request, keeps it for 10 minutes and sends the
 *   browser to the consent page.
 * - `GET /oauth/:id/requests/:reqId` tells the consent page what is being asked (and, when a
 *   Firebase token is sent, what the person's role would grant).
 * - `POST /oauth/:id/requests/:reqId/decision` approves (signed in, with a role) or denies.
 * No CORS here: only AgentCraft's own pages call these.
 * @param {{ store: object, config: object, clock: { now(): number }, verifyIdToken: Function | null, fetchImpl?: Function, resolveDns?: Function }} deps
 * @returns {import('express').Router}
 */
export function authorizeRouter({ store, config, clock, verifyIdToken, fetchImpl, resolveDns }) {
  const router = Router();
  const baseUrl = config.publicBaseUrl;
  const { limits } = config;
  const browserLimit = createLimiter(config.rateLimits.oauthAuthorize);
  const decisionLimit = createLimiter(config.rateLimits.oauthDecision);
  const signedIn = requireUser(verifyIdToken);
  const lookup = (id) => (SERVER_ID.test(id) ? store.get(id) : null);

  router.get('/oauth/:id/authorize', browserLimit, async (req, res) => {
    const server = lookup(req.params.id);
    const clientId = req.query.client_id;
    if (server && isMetadataDocumentUrl(clientId)) {
      const resolved = await resolveMetadataClient(server, clientId, {
        now: clock.now(),
        limits,
        fetchImpl,
        resolveDns,
      });
      if (!resolved.ok) {
        return res
          .status(400)
          .set('Cache-Control', 'no-store')
          .type('html')
          .send(errorPage('Unknown app', resolved.reason));
      }
    }
    const result = server
      ? validateAuthorizeRequest(server, req.query, { baseUrl })
      : {
          page: {
            status: 404,
            title: 'Unknown server',
            message: 'This MCP server does not exist.',
          },
        };
    res.set('Cache-Control', 'no-store');
    if (result.page) {
      return res
        .status(result.page.status)
        .type('html')
        .send(errorPage(result.page.title, result.page.message));
    }
    if (result.redirect) return res.redirect(302, result.redirect);
    const pending = addPendingRequest(server, result.details, {
      now: clock.now(),
      ttlMs: limits.oauthRequestTtlMs,
    });
    const consent = new URLSearchParams({ server: server.id, request: pending.id });
    return res.redirect(302, `/oauth/consent.html?${consent}`);
  });

  const loadRequest = (req, _res, next) => {
    const server = lookup(req.params.id);
    const pending = server ? findPendingRequest(server, req.params.reqId, clock.now()) : null;
    if (!pending) {
      return next(
        errors.notFound('This sign-in request has expired. Connect again from your AI app.'),
      );
    }
    req.server = server;
    req.pending = pending;
    return next();
  };

  const viewer = async (req) => {
    if (!verifyIdToken || !req.get('authorization')) return null;
    try {
      return await verifyIdToken(req.get('authorization').replace(/^Bearer\s+/i, ''));
    } catch {
      return null;
    }
  };

  router.get('/oauth/:id/requests/:reqId', browserLimit, loadRequest, async (req, res) => {
    const { server, pending } = req;
    const user = await viewer(req);
    const role = user ? roleFor(server, user) : null;
    const granted = role ? effectiveScope(pending.scope, role) : null;
    res.set('Cache-Control', 'no-store').json({
      serverName: server.name,
      clientName: pending.clientName,
      clientHost: pending.clientHost,
      redirectHost: hostOf(pending.redirectUri),
      scopes: oauthScopeString(pending.scope).split(' '),
      expiresAt: new Date(pending.expiresAt).toISOString(),
      viewer: user && {
        email: user.email,
        isGuest: user.isGuest,
        role,
        scopes: granted ? oauthScopeString(granted).split(' ') : [],
        problem: role ? null : noAccessMessage(server, user),
      },
    });
  });

  router.post(
    '/oauth/:id/requests/:reqId/decision',
    decisionLimit,
    loadRequest,
    (req, _res, next) => {
      if (typeof req.body?.approve !== 'boolean') {
        return next(errors.validation('Send { "approve": true } or { "approve": false }'));
      }
      return req.body.approve ? signedIn(req, _res, next) : next();
    },
    (req, res, next) => {
      const { server, pending } = req;
      const back = { state: pending.state, iss: oauthUrls(baseUrl, server.id).issuer };
      res.set('Cache-Control', 'no-store');
      if (!req.body.approve) {
        server.oauth.requests.delete(pending.id);
        return res.json({
          redirect: withParams(pending.redirectUri, { error: 'access_denied', ...back }),
        });
      }
      const role = roleFor(server, req.user);
      if (!role) return next(errors.forbidden(noAccessMessage(server, req.user)));
      const code = issueCode(
        server,
        { request: pending, user: req.user, scope: effectiveScope(pending.scope, role) },
        {
          pepper: config.keyPepper,
          now: clock.now(),
          ttlMs: limits.oauthCodeTtlMs,
        },
      );
      return res.json({ redirect: withParams(pending.redirectUri, { code, ...back }) });
    },
  );
  return router;
}
