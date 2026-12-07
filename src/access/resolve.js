import { verifyAccessToken } from '../oauth/grants.js';
import { verifyInternalToken } from './internal-token.js';
import { verifyKey } from './keys.js';

const BEARER = /^Bearer\s+(\S{1,4096})$/i;

/**
 * Resolves the credential on an authenticated MCP request.
 * `Bearer ack_…` is a personal access key, `Bearer aat_…` an OAuth access token issued by
 * this server's own issuer, `Bearer ait_…` AgentCraft's own 60-second connection-test token;
 * anything else is rejected.
 * The result's scope is already min(credential scope, the holder's current role).
 * @param {object} server
 * @param {string | undefined} header the Authorization header
 * @param {{ pepper: string, now: number }} options
 * @returns {{ ok: true, credential: { id: string, kind: string, scope: string, actor: object } } | { ok: false, error: 'missing' | 'invalid_token' }}
 */
export function resolveCredential(server, header, { pepper, now }) {
  const match = BEARER.exec(header ?? '');
  if (!match) return { ok: false, error: 'missing' };
  const token = match[1];
  if (token.startsWith('ack_')) {
    const verified = verifyKey(server, token, { pepper, now });
    if (!verified) return { ok: false, error: 'invalid_token' };
    const { key, scope } = verified;
    return {
      ok: true,
      credential: {
        id: key.id,
        uid: key.holder.uid,
        kind: 'key',
        scope,
        actor: { kind: 'key', label: `${key.holder.email ?? 'owner'} · ${key.label}` },
      },
    };
  }
  if (token.startsWith('aat_')) {
    const verified = verifyAccessToken(server, token, { pepper, now });
    if (!verified) return { ok: false, error: 'invalid_token' };
    const { grant, scope } = verified;
    return {
      ok: true,
      credential: {
        id: grant.id,
        uid: grant.user.uid,
        kind: 'oauth',
        scope,
        actor: { kind: 'oauth', label: `${grant.user.email ?? 'owner'} · ${grant.clientName}` },
      },
    };
  }
  if (token.startsWith('ait_')) {
    const internal = verifyInternalToken(server, token, { pepper, now });
    if (!internal) return { ok: false, error: 'invalid_token' };
    return {
      ok: true,
      credential: {
        id: `internal:${internal.uid}`,
        uid: internal.uid,
        kind: 'internal',
        scope: internal.scope,
        actor: { kind: 'internal', label: internal.label },
      },
    };
  }
  return { ok: false, error: 'invalid_token' };
}
