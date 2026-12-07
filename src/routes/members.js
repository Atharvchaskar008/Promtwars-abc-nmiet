import { Router } from 'express';
import { loadServer, requireOwner } from '../auth/roles.js';
import { addMember, changeMemberRole, memberView, removeMember } from '../store/team.js';

/**
 * Team management (owner only): list, add by email, change role, remove.
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler, limits: object }} deps
 * @returns {import('express').Router}
 */
export function membersRouter({ store, clock, auth, limits }) {
  const router = Router();
  const owner = [auth, loadServer(store), requireOwner];

  router.get('/api/servers/:id/members', ...owner, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      members: [...req.server.members.values()].map(memberView),
      domainRules: req.server.settings.domainRules,
    });
  });

  router.post('/api/servers/:id/members', ...owner, (req, res) => {
    const member = addMember(req.server, req.body, { now: clock.now(), by: req.user.uid, limits });
    res.status(201).json({ member: memberView(member) });
  });

  router.patch('/api/servers/:id/members/:memberId', ...owner, (req, res) => {
    res.json({ member: memberView(changeMemberRole(req.server, req.params.memberId, req.body)) });
  });

  router.delete('/api/servers/:id/members/:memberId', ...owner, (req, res) => {
    removeMember(req.server, req.params.memberId);
    res.status(204).end();
  });

  return router;
}
