import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { LIMITS } from '../config.js';
import { errors, parseOrThrow } from '../errors.js';
import { roleFor, scopeForRole } from '../auth/roles.js';
import { SCOPES, hasScope } from '../engine/scope.js';
import { plainText } from '../text.js';
import { effectiveScope } from './scopes.js';
import { hashSecret, newSecret, sameHash } from './secrets.js';

const DAY = 86_400_000;
/** Personal access keys: `ack_` + 43 base64url characters. */
export const KEY_PATTERN = /^ack_[A-Za-z0-9_-]{43}$/;
/** Key lifetime when none is given. */
export const DEFAULT_KEY_DAYS = 90;

/** Body of `POST /keys`. */
export const CreateKeySchema = z
  .object({
    label: z
      .string()
      .max(200)
      .transform((v) => plainText(v, 40))
      .pipe(z.string().min(1, 'Give the key a label')),
    scope: z.enum(SCOPES),
    expiresInDays: z.number().int().min(1).max(365).default(DEFAULT_KEY_DAYS),
  })
  .strict();

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const active = (key, now) => !key.revokedAt && (!key.expiresAt || key.expiresAt > now);

/** True when the key belongs to this person (same uid, or same verified member email). */
export function holdsKey(key, user) {
  return (
    key.holder.uid === user.uid ||
    (key.holder.email !== null && key.holder.email === user.email && user.emailVerified)
  );
}

/**
 * Key metadata as shown in the API: never the secret or its hash.
 * @param {object} key
 */
export function keyView(key) {
  return {
    id: key.id,
    label: key.label,
    scope: key.scope,
    hint: key.hint,
    holder: key.holder.email ?? 'owner',
    createdAt: iso(key.createdAt),
    expiresAt: iso(key.expiresAt),
    revokedAt: iso(key.revokedAt),
    lastUsedAt: iso(key.lastUsedAt),
  };
}

/**
 * Creates a personal key for the signed-in person, with a scope no higher than their role.
 * The secret is returned once and only its HMAC is kept.
 * @param {object} server
 * @param {{ uid: string, email: string | null, emailVerified: boolean, isGuest: boolean }} user
 * @param {unknown} body `{ label, scope, expiresInDays? }`
 * @param {{ pepper: string, now: number, limits?: object }} options
 * @returns {{ key: object, secret: string }}
 */
export function createKey(server, user, body, { pepper, now, limits = LIMITS }) {
  const input = parseOrThrow(CreateKeySchema, body, 'Give a label and a scope');
  const allowed = scopeForRole(roleFor(server, user));
  if (!allowed) throw errors.notFound('Server not found');
  if (!hasScope(allowed, input.scope)) {
    throw errors.validation(`Your role allows keys up to "${allowed}" scope`);
  }
  const live = [...server.keys.values()].filter((k) => active(k, now)).length;
  if (live >= limits.maxKeysPerServer) {
    throw errors.limitReached(`A server can have ${limits.maxKeysPerServer} active keys`);
  }
  const secret = newSecret('ack');
  const key = {
    id: `k-${randomBytes(6).toString('hex')}`,
    serverId: server.id,
    holder: {
      uid: user.uid,
      email: user.uid === server.ownerUid ? null : user.email,
      isGuest: Boolean(user.isGuest),
    },
    label: input.label,
    scope: input.scope,
    hint: `${secret.slice(0, 8)}…`,
    hash: hashSecret(pepper, secret),
    createdAt: now,
    expiresAt: now + input.expiresInDays * DAY,
    revokedAt: null,
    lastUsedAt: null,
  };
  server.keys.set(key.id, key);
  return { key, secret };
}

/**
 * Resolves a presented secret on one server. Every stored hash is compared in constant time.
 * Returns null for unknown, revoked or expired keys, keys of another server, and holders who
 * no longer have a role. Scope = min(key scope, the holder's current role).
 * @param {object} server
 * @param {string} secret
 * @param {{ pepper: string, now: number }} options
 * @returns {{ key: object, scope: string, role: string } | null}
 */
export function verifyKey(server, secret, { pepper, now }) {
  if (typeof secret !== 'string' || !KEY_PATTERN.test(secret)) return null;
  const hash = hashSecret(pepper, secret);
  let found = null;
  for (const key of server.keys.values()) {
    if (sameHash(key.hash, hash)) found = key;
  }
  if (!found || found.serverId !== server.id || !active(found, now)) return null;
  const holder = {
    uid: found.holder.uid,
    email: found.holder.email,
    emailVerified: found.holder.email !== null,
    isGuest: found.holder.isGuest,
  };
  const role = roleFor(server, holder);
  if (!role) return null;
  found.lastUsedAt = now;
  return { key: found, scope: effectiveScope(found.scope, role), role };
}

/**
 * Keys a person may see: the owner sees all, others only their own.
 * @param {object} server
 * @param {object} user
 * @param {string} role
 * @returns {object[]}
 */
export function visibleKeys(server, user, role) {
  const keys = [...server.keys.values()];
  return role === 'owner' ? keys : keys.filter((k) => holdsKey(k, user));
}

/**
 * Revokes a key: the owner may revoke any, others only their own (anything else is 404).
 * @param {object} server
 * @param {string} keyId
 * @param {{ user: object, role: string, now: number }} options
 * @returns {object} the key
 */
export function revokeKey(server, keyId, { user, role, now }) {
  const key = server.keys.get(keyId);
  if (!key || (role !== 'owner' && !holdsKey(key, user))) throw errors.notFound('Key not found');
  key.revokedAt ??= now;
  return key;
}

/**
 * Revokes every active key held by a member email (used when a member is removed).
 * @param {object} server
 * @param {string} email
 * @param {number} now
 * @returns {number} how many keys were revoked
 */
export function revokeMemberKeys(server, email, now) {
  let count = 0;
  for (const key of server.keys.values()) {
    if (key.holder.email === email && !key.revokedAt) {
      key.revokedAt = now;
      count += 1;
    }
  }
  return count;
}
