import { randomBytes, randomUUID } from 'node:crypto';
import { hashSecret, newSecret } from '../access/secrets.js';

/**
 * A server's OAuth state. It lives on the server object, so a client, code or token of one
 * server can never be found through another (audience binding by construction), and it is
 * dropped with the server.
 * @returns {{ clients: Map<string, object>, requests: Map<string, object>, codes: Map<string, object>, grants: Map<string, object>, tokens: Map<string, object> }}
 */
export function createOAuthState() {
  return {
    clients: new Map(),
    requests: new Map(),
    codes: new Map(),
    grants: new Map(),
    tokens: new Map(),
  };
}

const hasActiveGrant = (state, clientId) =>
  [...state.grants.values()].some((grant) => grant.clientId === clientId && !grant.revokedAt);

/**
 * Stores a registered client. When the server is at its limit, the oldest registration with
 * no active grant is dropped first, so unused registrations can't lock others out.
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {{ client_name: string, redirect_uris: string[], grant_types: string[], response_types: string[] }} metadata
 * @param {{ now: number, limits: { maxOAuthClientsPerServer: number }, clientId?: string }} options
 * @returns {object | null} the client, or null when every slot holds an active grant
 */
export function addClient(server, metadata, { now, limits, clientId = randomUUID() }) {
  const { clients } = server.oauth;
  if (clients.size >= limits.maxOAuthClientsPerServer) {
    const unused = [...clients.values()].find((c) => !hasActiveGrant(server.oauth, c.client_id));
    if (!unused) return null;
    clients.delete(unused.client_id);
  }
  const client = {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    ...metadata,
    token_endpoint_auth_method: 'none',
  };
  clients.set(client.client_id, client);
  return client;
}

/**
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {unknown} clientId
 * @returns {object | null}
 */
export function findClient(server, clientId) {
  return typeof clientId === 'string' ? (server.oauth.clients.get(clientId) ?? null) : null;
}

/** Upper bound on pending sign-in requests and unredeemed codes kept per server. */
const MAX_PENDING = 500;

/**
 * Drops expired entries, then the oldest ones while the map is over `max`.
 * @param {Map<string, { expiresAt: number }>} map
 * @param {number} now
 * @param {number} [max]
 */
export function prune(map, now, max = MAX_PENDING) {
  for (const [id, entry] of map) if (entry.expiresAt <= now) map.delete(id);
  for (const id of map.keys()) {
    if (map.size < max) break;
    map.delete(id);
  }
}

/**
 * Lookup key for a code or token: its HMAC under the pepper. Codes and tokens are never
 * stored in plain form; a leaked store can't be replayed.
 * @param {string} pepper
 * @param {string} secret
 * @returns {string}
 */
export function secretKey(pepper, secret) {
  return hashSecret(pepper, secret).toString('base64url');
}

/**
 * Saves a validated authorization request until the person decides on the consent page.
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {object} details client, redirect, PKCE challenge, scope, state and resource
 * @param {{ now: number, ttlMs: number }} options
 * @returns {object} the pending request, with its unguessable id
 */
export function addPendingRequest(server, details, { now, ttlMs }) {
  const { requests } = server.oauth;
  prune(requests, now);
  const request = {
    id: `req_${randomBytes(24).toString('base64url')}`,
    ...details,
    expiresAt: now + ttlMs,
  };
  requests.set(request.id, request);
  return request;
}

/**
 * A pending request that has not expired, or null.
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {unknown} id
 * @param {number} now
 */
export function findPendingRequest(server, id, now) {
  const request = typeof id === 'string' ? server.oauth.requests.get(id) : undefined;
  return request && request.expiresAt > now ? request : null;
}

/**
 * Turns an approved request into a single-use authorization code bound to the client,
 * redirect URI, PKCE challenge, resource and the person who approved.
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {{ request: object, user: { uid: string, email: string | null, emailVerified: boolean, isGuest: boolean }, scope: 'staff' | 'editor' }} approval
 *   the pending request (removed here), the person who approved and the granted scope, already
 *   capped by their role
 * @param {{ pepper: string, now: number, ttlMs: number }} options
 * @returns {string} the code (shown once, in the redirect)
 */
export function issueCode(server, { request, user, scope }, { pepper, now, ttlMs }) {
  const { codes, requests } = server.oauth;
  requests.delete(request.id);
  prune(codes, now);
  const code = newSecret('acd');
  codes.set(secretKey(pepper, code), {
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    resource: request.resource,
    user: {
      uid: user.uid,
      email: user.email,
      emailVerified: user.emailVerified,
      isGuest: user.isGuest,
    },
    scope,
    expiresAt: now + ttlMs,
    usedAt: null,
    grantId: null,
  });
  return code;
}
