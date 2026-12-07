import { errors } from '../errors.js';
import { SERVER_ID } from '../store/memory-store.js';

/** Roles a person can hold on a server, highest first. */
export const ROLES = Object.freeze(['owner', 'editor', 'staff']);

/** Roles the owner can give to members and domain rules. */
export const MEMBER_ROLES = Object.freeze(['editor', 'staff']);

const ROLE_SCOPE = Object.freeze({ owner: 'editor', editor: 'editor', staff: 'staff' });

/**
 * A person's role on a server: owner by uid; otherwise only a verified email can match a
 * member entry (first) or a domain rule. Guests, unverified emails and demo servers get null.
 * @param {{ ownerUid: string, system?: boolean, members: Map<string, { role: string }>, settings: { domainRules: { domain: string, role: string }[] } }} server
 * @param {{ uid: string, email: string | null, emailVerified: boolean, isGuest?: boolean } | null} user
 * @returns {'owner' | 'editor' | 'staff' | null}
 */
export function roleFor(server, user) {
  if (!user || server.system) return null;
  if (user.uid === server.ownerUid) return 'owner';
  if (user.isGuest || !user.emailVerified || !user.email) return null;
  const email = user.email.toLowerCase();
  const member = server.members.get(email);
  if (member) return member.role;
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return server.settings.domainRules.find((rule) => rule.domain === domain)?.role ?? null;
}

/**
 * The highest MCP scope a role allows (owners and editors: editor; staff: staff).
 * @param {string | null} role
 * @returns {'editor' | 'staff' | null}
 */
export function scopeForRole(role) {
  return ROLE_SCOPE[role] ?? null;
}

/**
 * Loads `req.params.id` into `req.server` and the caller's role into `req.role`.
 * Unknown servers and servers the caller has no role on both answer 404, so existence is
 * never revealed. Access counts as activity.
 * @param {{ get(id: string): object | null, touch(server: object): void }} store
 * @returns {import('express').RequestHandler}
 */
export function loadServer(store) {
  return (req, _res, next) => {
    const server = SERVER_ID.test(req.params.id) ? store.get(req.params.id) : null;
    const role = server ? roleFor(server, req.user) : null;
    if (!role) return next(errors.notFound('Server not found'));
    store.touch(server);
    req.server = server;
    req.role = role;
    return next();
  };
}

/** Allows only the server owner (members get 403). Use after loadServer. */
export function requireOwner(req, _res, next) {
  return next(
    req.role === 'owner' ? undefined : errors.forbidden('Only the server owner can do this'),
  );
}
