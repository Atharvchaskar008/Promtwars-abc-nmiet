import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer, requireOwner, roleFor } from '../auth/roles.js';
import { listPresets } from '../presets/index.js';
import { blueprint, serverSummary } from '../store/blueprint.js';
import { buildServer, parseCreateInput, serverFromPreset } from '../store/server-model.js';

/**
 * Server lifecycle: presets, create (upload or preset copy), list mine, read blueprint, delete.
 * @param {{ store: object, config: object, clock: { now(): number }, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function serversRouter({ store, config, clock, auth }) {
  const router = Router();
  const view = (server) => ({ baseUrl: config.publicBaseUrl, expiresAt: store.expiresAt(server) });
  const created = (req, res, server) => {
    server.audit.append({
      at: clock.now(),
      type: 'server_created',
      actor: actorFromUser(req.user, 'owner'),
      details: { datasets: server.datasets.size, tools: server.design.tools.length },
    });
    return res
      .status(201)
      .location(`/api/servers/${server.id}`)
      .json({
        server: serverSummary(server, 'owner', view(server)),
        blueprint: blueprint(server, 'owner', view(server)),
      });
  };
  const options = (req) => ({
    id: store.newId(),
    owner: req.user,
    now: clock.now(),
    limits: config.limits,
    engine: store.engine,
  });

  router.get('/api/presets', (_req, res) => {
    res.json({ presets: listPresets() });
  });

  router.get('/api/me/servers', auth, (req, res) => {
    const servers = store
      .list()
      .map((server) => ({ server, role: roleFor(server, req.user) }))
      .filter(({ role }) => role)
      .map(({ server, role }) => serverSummary(server, role, view(server)));
    res.set('Cache-Control', 'no-store').json({ servers });
  });

  router.post('/api/servers', auth, async (req, res) => {
    const input = parseCreateInput(req.body);
    store.assertCapacity(req.user);
    created(req, res, store.add(await buildServer(input, options(req))));
  });

  router.post('/api/servers/from-preset/:presetId', auth, async (req, res) => {
    store.assertCapacity(req.user);
    created(req, res, store.add(await serverFromPreset(req.params.presetId, options(req))));
  });

  router.get('/api/servers/:id', auth, loadServer(store), (req, res) => {
    res
      .set('Cache-Control', 'no-store')
      .json({ blueprint: blueprint(req.server, req.role, view(req.server)) });
  });

  router.delete('/api/servers/:id', auth, loadServer(store), requireOwner, (req, res) => {
    store.delete(req.server.id);
    res.status(204).end();
  });

  return router;
}
