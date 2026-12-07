/** Headers MCP and OAuth clients may send cross-origin. */
export const CORS_ALLOWED_HEADERS =
  'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Method, Mcp-Session-Id, Last-Event-ID';

/**
 * Open CORS (any origin, no credentials) for the endpoints AI apps call from browsers:
 * MCP, OAuth discovery, registration, token and revocation. Never used for `/api`.
 * Answers preflight requests itself.
 * @type {import('express').RequestHandler}
 */
export function openCors(req, res, next) {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id, Retry-After',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  if (req.method !== 'OPTIONS') return next();
  res.set({
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': CORS_ALLOWED_HEADERS,
    'Access-Control-Max-Age': '600',
  });
  return res.status(204).end();
}
