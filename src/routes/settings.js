import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer, requireOwner } from '../auth/roles.js';
import { applySettings, settingsView } from '../store/settings.js';

/**
 * Owner-only security settings:
 * - `GET /api/servers/:id/settings`
 * - `PATCH /api/servers/:id/settings`: mode, audiences, field levels, editable tables,
 *   disabled tools and domain rules; all-or-nothing, then the tools are re-designed.
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler[], config: object }} deps
 * @returns {import('express').Router}
 */
export function settingsRouter({ store, clock, auth, config }) {
  const router = Router();
  const owner = [auth, loadServer(store), requireOwner];

  router.get('/api/servers/:id/settings', ...owner, (req, res) => {
    res.set('Cache-Control', 'no-store').json({ settings: settingsView(req.server) });
  });

  router.patch('/api/servers/:id/settings', ...owner, (req, res) => {
    const { server } = req;
    const before = server.design.manifestHash;
    const { changed, warnings } = applySettings(server, req.body, { limits: config.limits });
    const { manifestHash, counts } = server.design;
    server.audit.append({
      at: clock.now(),
      type: 'settings_changed',
      actor: actorFromUser(req.user, req.role),
      details: { changed, manifestHash, toolsChanged: manifestHash !== before },
    });
    res.set('Cache-Control', 'no-store').json({
      settings: settingsView(server),
      manifestHash,
      counts,
      warnings,
    });
  });

  return router;
}
