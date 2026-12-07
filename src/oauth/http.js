import { SERVER_ID } from '../store/memory-store.js';

/**
 * Sends an OAuth-format error (`{ error, error_description }`), never cached.
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} error OAuth error code, e.g. `invalid_request`
 * @param {string} description
 */
export function oauthError(res, status, error, description) {
  return res
    .status(status)
    .set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' })
    .json({ error, error_description: description });
}

/**
 * Loads `req.params.id` into `req.server`; unknown servers answer an OAuth-format 404.
 * @param {{ get(id: string): object | null }} store
 * @returns {import('express').RequestHandler}
 */
export function loadOAuthServer(store) {
  return (req, res, next) => {
    const server = SERVER_ID.test(req.params.id) ? store.get(req.params.id) : null;
    if (!server) return oauthError(res, 404, 'invalid_request', 'Unknown server');
    req.server = server;
    return next();
  };
}
