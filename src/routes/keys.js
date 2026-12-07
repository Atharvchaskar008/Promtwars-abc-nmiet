import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer } from '../auth/roles.js';
import { createKey, keyView, revokeKey, visibleKeys } from '../access/keys.js';

/**
 * Personal access keys: each person creates their own; the owner sees and revokes all,
 * members only their own. Secrets are returned once, at creation.
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler[], config: object }} deps
 * @returns {import('express').Router}
 */
export function keysRouter({ store, clock, auth, config }) {
  const router = Router();
  const member = [auth, loadServer(store)];
  const record = (req, type, key) =>
    req.server.audit.append({
      at: clock.now(),
      type,
      actor: actorFromUser(req.user, req.role),
      details: { keyId: key.id, label: key.label, scope: key.scope },
    });

  router.get('/api/servers/:id/keys', ...member, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      keys: visibleKeys(req.server, req.user, req.role).map(keyView),
    });
  });

  router.post('/api/servers/:id/keys', ...member, (req, res) => {
    const { key, secret } = createKey(req.server, req.user, req.body, {
      pepper: config.keyPepper,
      now: clock.now(),
      limits: config.limits,
    });
    record(req, 'key_created', key);
    res
      .status(201)
      .set('Cache-Control', 'no-store')
      .json({
        key: keyView(key),
        secret,
        notice: 'Copy this key now. It will not be shown again.',
      });
  });

  router.delete('/api/servers/:id/keys/:keyId', ...member, (req, res) => {
    const key = revokeKey(req.server, req.params.keyId, {
      user: req.user,
      role: req.role,
      now: clock.now(),
    });
    record(req, 'key_revoked', key);
    res.status(204).end();
  });

  return router;
}
