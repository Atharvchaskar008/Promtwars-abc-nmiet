import { Router } from 'express';
import { loadServer } from '../auth/roles.js';
import { errors } from '../errors.js';
import { connectKit } from '../publish/connect-kit.js';
import { registryServerJson } from '../publish/registry.js';

/**
 * Publish artefacts for owners and members:
 * - `GET /api/servers/:id/connect`: step-by-step connection cards per AI app.
 * - `GET /api/servers/:id/server.json`: MCP registry entry (public mode only).
 * @param {{ store: object, config: object, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function publishRouter({ store, config, auth }) {
  const router = Router();
  const member = [auth, loadServer(store)];

  router.get('/api/servers/:id/connect', ...member, (req, res) => {
    res
      .set('Cache-Control', 'no-store')
      .json(connectKit(req.server, { baseUrl: config.publicBaseUrl, role: req.role }));
  });

  router.get('/api/servers/:id/server.json', ...member, (req, res) => {
    const entry = registryServerJson(req.server, { baseUrl: config.publicBaseUrl });
    if (!entry) throw errors.notFound('Only public-mode servers have a server.json');
    res
      .set('Cache-Control', 'no-store')
      .set('Content-Disposition', 'attachment; filename="server.json"')
      .json(entry);
  });

  return router;
}
