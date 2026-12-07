import { AppError, errors } from '../errors.js';

const BEARER = /^Bearer\s+(\S{1,4096})$/i;
const MCP_CREDENTIAL = /^(ack|aat|art|acd|ait)_/;

/**
 * Express middleware for website and management routes: requires a Firebase ID token in
 * `Authorization: Bearer …` and sets `req.user`. Access keys and OAuth tokens are refused here;
 * they only work on MCP URLs.
 * @param {((idToken: string) => Promise<object>) | null} verifyIdToken injected verifier
 * @returns {import('express').RequestHandler}
 */
export function requireUser(verifyIdToken) {
  return async (req, _res, next) => {
    if (!verifyIdToken) return next(errors.notConfigured());
    const match = BEARER.exec(req.get('authorization') ?? '');
    if (!match) return next(errors.unauthorized('Sign in to continue'));
    if (MCP_CREDENTIAL.test(match[1])) {
      return next(errors.unauthorized('Access keys work only on MCP URLs. Sign in instead.'));
    }
    try {
      req.user = await verifyIdToken(match[1]);
      return next();
    } catch (error) {
      return next(
        error instanceof AppError ? error : errors.unauthorized('Sign-in expired or invalid'),
      );
    }
  };
}
