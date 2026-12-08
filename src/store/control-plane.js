// Keeps servers across restarts when DATABASE_URL is set: restores saved servers at boot, then
// saves changes every few seconds and once more on shutdown.
import { restoreServer } from './persist.js';
import { createPgBackend } from './postgres.js';
import { createSnapshotter } from './snapshot.js';

export const DATA_MISSING =
  "This server's data was cleared when the host restarted. Upload the files again to rebuild it.";

/**
 * Restores saved servers into `store` and starts saving. A restored server whose tables are not
 * on the data disk any more gets `status: 'data_missing'`: its settings, members and keys are
 * kept, and its tools explain what happened.
 * @param {{ url: string, store: object, engine: object, logger: { info: Function, warn: Function }, limits?: object, createPool?: Function, intervalMs?: number }} deps
 * @returns {Promise<{ restored: number, missing: number, forget: (id: string) => void, stop: () => Promise<void> }>}
 */
export async function startControlPlane({
  url,
  store,
  engine,
  logger,
  limits,
  createPool,
  intervalMs = 5000,
}) {
  const backend = createPgBackend({ url, logger, createPool });
  const snapshotter = createSnapshotter({ store, backend, logger });
  let restored = 0;
  let missing = 0;
  for (const doc of await backend.loadAll()) {
    try {
      const server = restoreServer(doc, { engine, limits });
      if (server.status === 'ready' && !(await engine.exists(server.id))) {
        server.status = 'data_missing';
        server.error = DATA_MISSING;
        missing += 1;
      }
      store.add(server);
      if (server.status === doc.status) snapshotter.remember(server.id, doc);
      restored += 1;
    } catch (error) {
      logger.warn('could not restore server', { serverId: doc?.id, error: error.message });
    }
  }
  logger.info('servers restored', { restored, missing });
  snapshotter.start(intervalMs);
  return {
    restored,
    missing,
    forget: (id) => snapshotter.forget(id),
    flush: () => snapshotter.flush(),
    async stop() {
      snapshotter.stop();
      await snapshotter.flush();
      await backend.close();
    },
  };
}
