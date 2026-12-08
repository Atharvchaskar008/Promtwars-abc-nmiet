import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { newSecret } from '../access/secrets.js';
import { effectiveScope } from '../access/scopes.js';
import { roleFor } from '../auth/roles.js';
import { oauthScopeString } from './scope.js';
import { secretKey } from './store.js';

/** RFC 7636 code verifier: 43–128 unreserved characters. */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/** Revoked grants kept for the connections list before the oldest are dropped. */
const MAX_REVOKED_GRANTS = 200;

const fail = (error, description) => ({ ok: false, error, description });

/**
 * Whether a PKCE verifier matches the S256 challenge stored with the code.
 * @param {string} verifier
 * @param {string} challenge
 * @returns {boolean}
 */
export function pkceMatches(verifier, challenge) {
  if (!CODE_VERIFIER.test(verifier)) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

const dropExpiredTokens = (tokens, now) => {
  for (const [key, token] of tokens) if (token.expiresAt <= now) tokens.delete(key);
};

const dropOldRevokedGrants = (grants) => {
  const revoked = [...grants.values()].filter((g) => g.revokedAt);
  for (const grant of revoked.slice(0, Math.max(0, revoked.length - MAX_REVOKED_GRANTS))) {
    grants.delete(grant.id);
  }
};

/**
 * Issues a fresh access token (1 h) and refresh token (30 days) for a grant. Only their
 * HMACs are stored. The scope is re-capped by the person's current role.
 * @param {object} server
 * @param {object} grant
 * @param {string} scope current effective scope
 * @param {{ pepper: string, now: number, limits: object }} options
 */
function issueTokens(server, grant, scope, { pepper, now, limits }) {
  const { tokens } = server.oauth;
  dropExpiredTokens(tokens, now);
  const access = newSecret('aat');
  const refresh = newSecret('art');
  tokens.set(secretKey(pepper, access), {
    kind: 'access',
    grantId: grant.id,
    expiresAt: now + limits.accessTokenTtlMs,
  });
  tokens.set(secretKey(pepper, refresh), {
    kind: 'refresh',
    grantId: grant.id,
    expiresAt: now + limits.refreshTokenTtlMs,
    usedAt: null,
  });
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(limits.accessTokenTtlMs / 1000),
    refresh_token: refresh,
    scope: oauthScopeString(scope),
  };
}

/**
 * Revokes a grant and deletes every token issued under it (the whole refresh family).
 * @param {object} server
 * @param {string} grantId
 * @param {number} now
 * @returns {boolean} whether an active grant was revoked
 */
export function revokeGrant(server, grantId, now) {
  const grant = server.oauth.grants.get(grantId);
  if (!grant || grant.revokedAt) return false;
  grant.revokedAt = now;
  for (const [key, token] of server.oauth.tokens) {
    if (token.grantId === grantId) server.oauth.tokens.delete(key);
  }
  return true;
}

/**
 * Exchanges an authorization code for tokens: single use, unexpired, same client and
 * redirect URI, PKCE verified, and the person must still have a role. Presenting a used code
 * again revokes every token issued from it.
 * @param {object} server
 * @param {{ code: string, clientId: string, redirectUri: string, verifier: string, resource?: string }} request
 * @param {{ pepper: string, now: number, limits: object }} options
 * @returns {{ ok: true, grant: object, tokens: object } | { ok: false, error: string, description: string }}
 */
export function redeemCode(server, { code, clientId, redirectUri, verifier, resource }, options) {
  const { pepper, now } = options;
  const record = server.oauth.codes.get(secretKey(pepper, code));
  if (!record || record.expiresAt <= now) {
    return fail('invalid_grant', 'The code is invalid or expired');
  }
  if (record.usedAt) {
    if (record.grantId) revokeGrant(server, record.grantId, now);
    return fail('invalid_grant', 'The code was already used; tokens issued from it are revoked');
  }
  if (record.clientId !== clientId) {
    return fail('invalid_grant', 'The code was issued to another app');
  }
  if (record.redirectUri !== redirectUri) {
    return fail('invalid_grant', 'redirect_uri does not match');
  }
  if (resource !== undefined && resource !== record.resource) {
    return fail('invalid_target', `resource must be ${record.resource}`);
  }
  if (!pkceMatches(verifier, record.codeChallenge)) {
    return fail('invalid_grant', 'code_verifier does not match the code challenge');
  }
  record.usedAt = now;
  const role = roleFor(server, record.user);
  const scope = role ? effectiveScope(record.scope, role) : null;
  if (!scope) return fail('invalid_grant', 'You no longer have access to this server');
  const client = server.oauth.clients.get(clientId);
  const grant = {
    id: `g-${randomBytes(6).toString('hex')}`,
    clientId,
    clientName: client?.client_name ?? 'Unnamed app',
    user: record.user,
    scope: record.scope,
    resource: record.resource,
    createdAt: now,
    lastUsedAt: null,
    revokedAt: null,
  };
  dropOldRevokedGrants(server.oauth.grants);
  server.oauth.grants.set(grant.id, grant);
  record.grantId = grant.id;
  return { ok: true, grant, role, tokens: issueTokens(server, grant, scope, options) };
}

/**
 * Rotates a refresh token: the old one stops working, and presenting it again revokes the
 * whole grant (a stolen token and the real app can't both keep going). The role is
 * re-checked; if it is gone, the grant is revoked.
 * @param {object} server
 * @param {{ refreshToken: string, clientId: string }} request
 * @param {{ pepper: string, now: number, limits: object }} options
 * @returns {{ ok: true, grant: object, tokens: object } | { ok: false, error: string, description: string }}
 */
export function refreshGrant(server, { refreshToken, clientId }, options) {
  const { pepper, now } = options;
  const record = server.oauth.tokens.get(secretKey(pepper, refreshToken));
  const grant = record?.kind === 'refresh' ? server.oauth.grants.get(record.grantId) : null;
  if (!grant || grant.revokedAt || record.expiresAt <= now) {
    return fail('invalid_grant', 'The refresh token is invalid, expired or revoked');
  }
  if (grant.clientId !== clientId) {
    return fail('invalid_grant', 'The token was issued to another app');
  }
  if (record.usedAt) {
    revokeGrant(server, grant.id, now);
    return fail('invalid_grant', 'The refresh token was already used; this connection is revoked');
  }
  const role = roleFor(server, grant.user);
  const scope = role ? effectiveScope(grant.scope, role) : null;
  if (!scope) {
    revokeGrant(server, grant.id, now);
    return fail('invalid_grant', 'You no longer have access to this server');
  }
  record.usedAt = now;
  return { ok: true, grant, tokens: issueTokens(server, grant, scope, options) };
}

/**
 * Verifies an `aat_` access token for an MCP request on this server. Tokens of other servers
 * are never found here. The scope is min(granted, current role).
 * @param {object} server
 * @param {string} secret
 * @param {{ pepper: string, now: number }} options
 * @returns {{ grant: object, scope: string, role: string } | null}
 */
export function verifyAccessToken(server, secret, { pepper, now }) {
  const record = server.oauth.tokens.get(secretKey(pepper, secret));
  if (record?.kind !== 'access' || record.expiresAt <= now) return null;
  const grant = server.oauth.grants.get(record.grantId);
  if (!grant || grant.revokedAt) return null;
  const role = roleFor(server, grant.user);
  const scope = role ? effectiveScope(grant.scope, role) : null;
  if (!scope) return null;
  grant.lastUsedAt = now;
  return { grant, scope, role };
}

/**
 * Revokes the grant behind an access or refresh token (RFC 7009). Unknown tokens are ignored.
 * @param {object} server
 * @param {string} secret
 * @param {{ pepper: string, now: number }} options
 * @returns {object | null} the revoked grant
 */
export function revokeByToken(server, secret, { pepper, now }) {
  const record = server.oauth.tokens.get(secretKey(pepper, secret));
  if (!record) return null;
  const grant = server.oauth.grants.get(record.grantId);
  return revokeGrant(server, record.grantId, now) ? grant : null;
}

/**
 * Revokes every grant held by an email (used when a member is removed).
 * @param {object} server
 * @param {string} email
 * @param {number} now
 * @returns {number} how many grants were revoked
 */
export function revokeMemberGrants(server, email, now) {
  let count = 0;
  for (const grant of server.oauth.grants.values()) {
    if (grant.user.email === email && revokeGrant(server, grant.id, now)) count += 1;
  }
  return count;
}

/**
 * A grant as shown in the connections list (no tokens).
 * @param {object} grant
 * @param {object} server
 */
export function grantView(grant, server) {
  const current = effectiveScope(grant.scope, roleFor(server, grant.user)) ?? grant.scope;
  return {
    id: grant.id,
    app: grant.clientName,
    holder: grant.user.uid === server.ownerUid ? 'owner' : grant.user.email,
    scopes: oauthScopeString(current).split(' '),
    createdAt: new Date(grant.createdAt).toISOString(),
    lastUsedAt: grant.lastUsedAt ? new Date(grant.lastUsedAt).toISOString() : null,
    revokedAt: grant.revokedAt ? new Date(grant.revokedAt).toISOString() : null,
  };
}
