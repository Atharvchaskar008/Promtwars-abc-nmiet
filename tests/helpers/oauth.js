import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';

/** A PKCE verifier and its S256 challenge. */
export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/**
 * Registers a public client and returns its id.
 * @param {import('express').Express} app
 * @param {string} serverId
 * @param {string} [redirectUri]
 */
export async function registerClient(app, serverId, redirectUri = 'https://app.example/callback') {
  const res = await request(app)
    .post(`/oauth/${serverId}/register`)
    .send({ redirect_uris: [redirectUri], client_name: 'Test App' });
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return res.body.client_id;
}

/**
 * The query of a valid authorization request; override any parameter.
 * @param {object} params
 */
export function authorizeQuery({ clientId, challenge, ...rest }) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'https://app.example/callback',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz-123',
    ...rest,
  };
}

/**
 * Runs authorize and returns the pending request id from the consent redirect.
 * @param {import('express').Express} app
 * @param {string} serverId
 * @param {object} query
 */
export async function startAuthorization(app, serverId, query) {
  const res = await request(app).get(`/oauth/${serverId}/authorize`).query(query);
  if (res.status !== 302) throw new Error(`authorize failed: ${res.status} ${res.text}`);
  return new URL(res.headers.location, 'http://x').searchParams.get('request');
}

/**
 * Runs the whole browser part of OAuth for a person and returns the code and its verifier.
 * @param {import('express').Express} app
 * @param {string} serverId
 * @param {{ token?: string, clientId?: string, scope?: string }} [options]
 */
export async function approvedCode(app, serverId, { token = 'tok-owner', clientId, scope } = {}) {
  const client = clientId ?? (await registerClient(app, serverId));
  const { verifier, challenge } = pkcePair();
  const reqId = await startAuthorization(
    app,
    serverId,
    authorizeQuery({ clientId: client, challenge, ...(scope && { scope }) }),
  );
  const decision = await request(app)
    .post(`/oauth/${serverId}/requests/${reqId}/decision`)
    .set('Authorization', `Bearer ${token}`)
    .send({ approve: true });
  if (decision.status !== 200) throw new Error(`decision failed: ${JSON.stringify(decision.body)}`);
  const code = new URL(decision.body.redirect).searchParams.get('code');
  return { clientId: client, code, verifier };
}

/**
 * Exchanges a code at the token endpoint (form-encoded, like real clients).
 * @param {import('express').Express} app
 * @param {string} serverId
 * @param {object} fields
 */
export function tokenRequest(app, serverId, fields) {
  return request(app).post(`/oauth/${serverId}/token`).type('form').send(fields);
}

/**
 * Full sign-in: returns the client id and the token response body.
 * @param {import('express').Express} app
 * @param {string} serverId
 * @param {{ token?: string, scope?: string }} [options]
 */
export async function connectWithOAuth(app, serverId, options) {
  const { clientId, code, verifier } = await approvedCode(app, serverId, options);
  const res = await tokenRequest(app, serverId, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: 'https://app.example/callback',
    client_id: clientId,
    code_verifier: verifier,
  });
  if (res.status !== 200) throw new Error(`token failed: ${JSON.stringify(res.body)}`);
  return { clientId, tokens: res.body };
}
