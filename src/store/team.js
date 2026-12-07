import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { LIMITS } from '../config.js';
import { errors, parseOrThrow } from '../errors.js';
import { MEMBER_ROLES } from '../auth/roles.js';

/** Most domain rules per server. */
export const MAX_DOMAIN_RULES = 10;

/**
 * Shared webmail domains: a rule for one of these would let anyone in, so it is refused.
 */
export const SHARED_EMAIL_DOMAINS = Object.freeze(
  new Set([
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'yahoo.com',
    'yahoo.co.in',
    'icloud.com',
    'me.com',
    'proton.me',
    'protonmail.com',
    'aol.com',
    'zoho.com',
    'rediffmail.com',
    'gmx.com',
    'mail.com',
  ]),
);

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const role = z.enum(MEMBER_ROLES);
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) => d.replace(/^@/, ''))
  .pipe(
    z
      .string()
      .regex(
        /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
        'Use a domain such as acme.in',
      ),
  )
  .refine(
    (d) => !SHARED_EMAIL_DOMAINS.has(d),
    'Shared email providers cannot be used as a domain rule',
  );

/** Body of `POST /members`. */
export const AddMemberSchema = z.object({ email, role }).strict();
/** Body of `PATCH /members/:memberId`. */
export const ChangeRoleSchema = z.object({ role }).strict();
/** Domain rules setting. */
export const DomainRulesSchema = z.array(z.object({ domain, role }).strict()).max(MAX_DOMAIN_RULES);

const iso = (ms) => new Date(ms).toISOString();

/**
 * Member as shown to the owner.
 * @param {{ id: string, email: string, role: string, addedAt: number }} member
 */
export const memberView = (member) => ({
  id: member.id,
  email: member.email,
  role: member.role,
  addedAt: iso(member.addedAt),
});

/**
 * The member with this id, or 404.
 * @param {object} server
 * @param {string} memberId
 */
export function findMember(server, memberId) {
  for (const member of server.members.values()) if (member.id === memberId) return member;
  throw errors.notFound('Member not found');
}

/**
 * Adds a member by email. Only verified sign-ins with this email will match (see roleFor).
 * @param {object} server
 * @param {unknown} body `{ email, role }`
 * @param {{ now: number, by: string, limits?: object }} options
 * @returns {object} the new member
 */
export function addMember(server, body, { now, by, limits = LIMITS }) {
  const input = parseOrThrow(
    AddMemberSchema,
    body,
    'Give a valid email and a role (staff or editor)',
  );
  if (server.ownerEmail && input.email === server.ownerEmail) {
    throw errors.validation('You already own this server');
  }
  if (server.members.has(input.email)) {
    throw errors.validation(`${input.email} is already a member; change their role instead`);
  }
  if (server.members.size >= limits.maxMembers) {
    throw errors.limitReached(`A server can have ${limits.maxMembers} members`);
  }
  const member = {
    id: `m-${randomBytes(6).toString('hex')}`,
    email: input.email,
    role: input.role,
    addedAt: now,
    addedBy: by,
  };
  server.members.set(member.email, member);
  return member;
}

/**
 * Changes a member's role. Takes effect on their next request, for every key and token.
 * @param {object} server
 * @param {string} memberId
 * @param {unknown} body `{ role }`
 * @returns {object} the member
 */
export function changeMemberRole(server, memberId, body) {
  const member = findMember(server, memberId);
  member.role = parseOrThrow(ChangeRoleSchema, body, 'Role must be staff or editor').role;
  return member;
}

/**
 * Removes a member.
 * @param {object} server
 * @param {string} memberId
 * @returns {object} the removed member
 */
export function removeMember(server, memberId) {
  const member = findMember(server, memberId);
  server.members.delete(member.email);
  return member;
}

/**
 * Replaces the domain rules (e.g. `acme.in -> staff`), de-duplicated by domain.
 * @param {object} server
 * @param {unknown} rules
 * @returns {{ domain: string, role: string }[]}
 */
export function setDomainRules(server, rules) {
  const parsed = parseOrThrow(DomainRulesSchema, rules, 'Invalid domain rules');
  server.settings.domainRules = [...new Map(parsed.map((r) => [r.domain, r])).values()];
  return server.settings.domainRules;
}
