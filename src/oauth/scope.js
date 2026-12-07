import { OAUTH_SCOPES } from './metadata.js';

/** RFC 6749 scope syntax: space-separated tokens of printable ASCII, no quotes or backslashes. */
const SCOPE_SYNTAX = /^[\x21\x23-\x5B\x5D-\x7E]+( [\x21\x23-\x5B\x5D-\x7E]+)*$/;

/**
 * Maps a requested OAuth `scope` parameter to the highest MCP scope asked for:
 * `agentcraft.write` asks for editor (read and propose changes), `agentcraft.read` for staff
 * (read only). Other well-formed scopes (openid, offline_access…) are ignored; no AgentCraft
 * scope at all means "whatever my role allows". The role caps it later.
 * @param {unknown} value
 * @returns {'staff' | 'editor' | null} null when the parameter is malformed
 */
export function requestedScope(value) {
  if (value === undefined || value === '') return 'editor';
  if (typeof value !== 'string' || value.length > 500 || !SCOPE_SYNTAX.test(value)) return null;
  const asked = new Set(value.split(' '));
  if (asked.has('agentcraft.write')) return 'editor';
  if (asked.has('agentcraft.read')) return 'staff';
  return 'editor';
}

/**
 * The OAuth scope string for an MCP scope: staff reads; editor reads and proposes changes.
 * @param {'staff' | 'editor'} scope
 * @returns {string}
 */
export function oauthScopeString(scope) {
  return scope === 'editor' ? OAUTH_SCOPES.join(' ') : OAUTH_SCOPES[0];
}
