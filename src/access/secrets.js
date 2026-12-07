import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * A new random secret with a type prefix, e.g. `ack_` + 43 base64url characters (32 bytes).
 * @param {string} prefix
 * @returns {string}
 */
export function newSecret(prefix) {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

/**
 * HMAC-SHA256 of a secret under the server pepper. Only this hash is stored.
 * @param {string} pepper
 * @param {string} secret
 * @returns {Buffer}
 */
export function hashSecret(pepper, secret) {
  return createHmac('sha256', pepper).update(secret).digest();
}

/**
 * Constant-time comparison of two hashes.
 * @param {Buffer} a
 * @param {Buffer} b
 * @returns {boolean}
 */
export function sameHash(a, b) {
  return a.length === b.length && timingSafeEqual(a, b);
}
