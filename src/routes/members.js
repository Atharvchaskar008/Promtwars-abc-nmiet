import { Router } from 'express';
import { loadServer, requireOwner } from '../auth/roles.js';
import { actorFromUser } from '../access/audit.js';
import { revokeMemberKeys } from '../access/keys.js';
import { revokeMemberGrants } from '../oauth/grants.js';
import { addMember, changeMemberRole, memberView, removeMember } from '../store/team.js';

/**
 * Team management (owner only): list, add by email, change role, remove (which also revokes
 * the member's keys).
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler[], limits: object }} deps
 * @returns {import('express').Router}
 */
export function membersRouter({ store, clock, auth, limits }) {
  const router = Router();
  const owner = [auth, loadServer(store), requireOwner];
  const record = (req, type, details) =>
    req.server.audit.append({
      at: clock.now(),
      type,
      actor: actorFromUser(req.user, 'owner'),
      details,
    });

  router.get('/api/servers/:id/members', ...owner, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      members: [...req.server.members.values()].map(memberView),
      domainRules: req.server.settings.domainRules,
    });
  });

  router.post('/api/servers/:id/members', ...owner, (req, res) => {
    const member = addMember(req.server, req.body, { now: clock.now(), by: req.user.uid, limits });
    record(req, 'member_added', { email: member.email, role: member.role });
    res.status(201).json({ member: memberView(member) });
  });

  router.patch('/api/servers/:id/members/:memberId', ...owner, (req, res) => {
    const member = changeMemberRole(req.server, req.params.memberId, req.body);
    record(req, 'member_role_changed', { email: member.email, role: member.role });
    res.json({ member: memberView(member) });
  });

  router.delete('/api/servers/:id/members/:memberId', ...owner, (req, res) => {
    const member = removeMember(req.server, req.params.memberId);
    const now = clock.now();
    const keysRevoked = revokeMemberKeys(req.server, member.email, now);
    const appsRevoked = revokeMemberGrants(req.server, member.email, now);
    record(req, 'member_removed', { email: member.email, keysRevoked, appsRevoked });
    res.status(204).end();
  });

  return router;
}
