import request from 'supertest';
import { bearer } from './auth.js';

/**
 * Creates a server from a preset through the API and returns its id.
 * @param {import('express').Express} app
 * @param {string} token fixture token of the owner
 * @param {string} [presetId]
 * @returns {Promise<string>}
 */
export async function createPresetServer(app, token, presetId = 'skyroute') {
  const res = await request(app)
    .post(`/api/servers/from-preset/${presetId}`)
    .set('Authorization', bearer(token));
  if (res.status !== 201) {
    throw new Error(`create failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.server.id;
}

/**
 * Authenticated request helper: `as(app, 'tok-owner').get('/api/...')`.
 * @param {import('express').Express} app
 * @param {string} token
 */
export function as(app, token) {
  const agent = request(app);
  const wrap = (method) => (url) => agent[method](url).set('Authorization', bearer(token));
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), delete: wrap('delete') };
}
