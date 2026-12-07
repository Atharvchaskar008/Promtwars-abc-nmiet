import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { errors } from '../errors.js';

/** Rate-limit key for the client address (IPv6 grouped by subnet). */
export const keyByIp = (req) => `ip:${ipKeyGenerator(req.ip ?? '')}`;

/** Rate-limit key for a signed-in person (after requireUser), else the address. */
export const keyByUser = (req) => (req.user?.uid ? `uid:${req.user.uid}` : keyByIp(req));

/** Rate-limit key for an MCP credential (key, OAuth grant), else the address. */
export const keyByCredential = (req) =>
  req.credential?.id ? `cred:${req.credential.id}` : keyByIp(req);

const RPC_LIMITED = {
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Rate limit exceeded. Wait a minute and try again.' },
  id: null,
};

/**
 * A rate limiter with standard `RateLimit` and `Retry-After` headers. API routes answer with
 * the usual JSON error (429 RATE_LIMITED); MCP routes answer with a JSON-RPC style error;
 * OAuth routes answer in OAuth error format.
 * @param {{ windowMs: number, limit: number }} rule a RATE_LIMITS entry
 * @param {{ key?: (req: import('express').Request) => string, format?: 'api' | 'mcp' | 'oauth' }} [options]
 * @returns {import('express').RequestHandler}
 */
export function createLimiter(rule, { key = keyByIp, format = 'api' } = {}) {
  return rateLimit({
    windowMs: rule.windowMs,
    limit: rule.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: key,
    handler: (_req, res, next) => {
      if (format === 'mcp') return res.status(429).json(RPC_LIMITED);
      if (format === 'oauth') {
        return res
          .status(429)
          .json({ error: 'slow_down', error_description: 'Too many requests. Try again later.' });
      }
      return next(errors.rateLimited());
    },
  });
}
