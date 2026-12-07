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
