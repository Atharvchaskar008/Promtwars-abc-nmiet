import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer, requireOwner, roleFor } from '../auth/roles.js';
import { listPresets } from '../presets/index.js';
import { blueprint, logFields, serverSummary } from '../store/blueprint.js';
import { buildFromUploads } from '../store/build-job.js';
import { buildServer, parseCreateInput, serverFromPreset } from '../store/server-model.js';

/**
 * Server lifecycle: presets, create (inline tables, uploaded files or a preset copy), list
 * mine, read blueprint, delete. Servers from uploaded files build in the background: the
 * create call answers `202` and the app polls `GET /api/servers/:id` for `status`/`progress`.
 * @param {{ store: object, uploads: object, config: object, clock: { now(): number }, logger: object, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function serversRouter({ store, uploads, config, clock, logger, auth }) {
  const router = Router();
  const view = (server) => ({ baseUrl: config.publicBaseUrl, expiresAt: store.expiresAt(server) });
  const created = (req, res, server, source) => {
    logger.info('server created', { ...logFields(server), source });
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
    if (input.uploads.length === 0) {
      created(req, res, store.add(await buildServer(input, options(req))), 'tables');
      return;
    }
    const files = uploads.claim(
      req.user,
      input.uploads.map((u) => u.uploadId),
    );
    const { server } = buildFromUploads(
      { store, uploads, clock, logger },
      input,
      files,
      options(req),
    );
    logger.info('server build started', {
      id: server.id,
      files: files.length,
      bytes: server.dataBytes,
    });
    res
      .status(202)
      .location(`/api/servers/${server.id}`)
      .json({
        id: server.id,
        status: server.status,
        server: serverSummary(server, 'owner', view(server)),
      });
  });

  router.post('/api/servers/from-preset/:presetId', auth, async (req, res) => {
    store.assertCapacity(req.user);
    const server = await serverFromPreset(req.params.presetId, options(req));
    created(req, res, store.add(server), 'preset');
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
