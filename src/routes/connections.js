import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer } from '../auth/roles.js';
import { errors } from '../errors.js';
import { grantView, revokeGrant } from '../oauth/grants.js';

/** Grants a person may see and revoke: the owner sees all, members only their own. */
const visibleGrants = (server, user, role) =>
  [...server.oauth.grants.values()]
    .filter((grant) => role === 'owner' || grant.user.uid === user.uid)
    .reverse();

/**
 * AI app connections made through OAuth sign-in:
 * - `GET /api/servers/:id/connections` lists them (no tokens), newest first.
 * - `DELETE /api/servers/:id/connections/:grantId` disconnects one at once.
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function connectionsRouter({ store, clock, auth }) {
  const router = Router();
  const member = [auth, loadServer(store)];

  router.get('/api/servers/:id/connections', ...member, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      connections: visibleGrants(req.server, req.user, req.role).map((g) =>
        grantView(g, req.server),
      ),
    });
  });

  router.delete('/api/servers/:id/connections/:grantId', ...member, (req, res) => {
    const grant = visibleGrants(req.server, req.user, req.role).find(
      (g) => g.id === req.params.grantId && !g.revokedAt,
    );
    if (!grant) throw errors.notFound('Connection not found');
    const now = clock.now();
    revokeGrant(req.server, grant.id, now);
    req.server.audit.append({
      at: now,
      type: 'oauth_grant_revoked',
      actor: actorFromUser(req.user, req.role),
      details: { app: grant.clientName, holder: grant.user.email ?? 'owner', by: req.role },
    });
    res.status(204).end();
  });

  return router;
}
