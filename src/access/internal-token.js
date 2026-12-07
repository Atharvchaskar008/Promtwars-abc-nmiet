import { hashSecret, newSecret } from './secrets.js';

const keyOf = (pepper, secret) => hashSecret(pepper, secret).toString('base64url');

/**
 * Issues a short-lived internal token (`ait_`) for AgentCraft's own connection test. It is
 * used only for a loopback call to the server's MCP URL and is never returned to anyone.
 * @param {{ internalTokens: Map<string, object> }} server
 * @param {{ scope: string, label: string, uid: string }} holder
 * @param {{ pepper: string, now: number, ttlMs: number }} options
 * @returns {string} the token
 */
export function issueInternalToken(server, { scope, label, uid }, { pepper, now, ttlMs }) {
  for (const [key, token] of server.internalTokens) {
    if (token.expiresAt <= now) server.internalTokens.delete(key);
  }
  const secret = newSecret('ait');
  server.internalTokens.set(keyOf(pepper, secret), { scope, label, uid, expiresAt: now + ttlMs });
  return secret;
}

/**
 * @param {{ internalTokens: Map<string, object> }} server
 * @param {string} secret
 * @param {{ pepper: string, now: number }} options
 * @returns {{ scope: string, label: string, uid: string } | null}
 */
export function verifyInternalToken(server, secret, { pepper, now }) {
  const token = server.internalTokens.get(keyOf(pepper, secret));
  return token && token.expiresAt > now ? token : null;
}

/**
 * Ends an internal token as soon as the test is done.
 * @param {{ internalTokens: Map<string, object> }} server
 * @param {string} secret
 * @param {string} pepper
 */
export function revokeInternalToken(server, secret, pepper) {
  server.internalTokens.delete(keyOf(pepper, secret));
}
