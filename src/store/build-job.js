import { actorFromUser } from '../access/audit.js';
import { AppError } from '../errors.js';
import { logFields } from './blueprint.js';
import { loadServerData, serverShell } from './server-model.js';

/**
 * Marks a build as failed with a message that is safe to show; unexpected errors are logged.
 * @param {object} server
 * @param {unknown} error
 * @param {{ error: Function }} logger
 */
function markFailed(server, error, logger) {
  const known = error instanceof AppError;
  server.status = 'failed';
  server.progress = null;
  server.error = known
    ? error.message
    : 'The data could not be loaded. Check the files and try again.';
  if (!known) logger.error('server build failed', { serverId: server.id, message: error.message });
}

/**
 * Starts building a server from claimed uploads. The server is in the store at once with
 * `status: 'building'` and a `progress` step, so the app can poll it; it becomes `ready`, or
 * `failed` with a message that is safe to show. Upload files are deleted when the build ends.
 * @param {{ store: object, uploads: object, clock: { now(): number }, logger: { info: Function, error: Function } }} deps
 * @param {object} input validated create input (with `uploads`)
 * @param {{ id: string, name: string, kind: 'csv' | 'json', size: number, path: string }[]} files claimed uploads, in input order
 * @param {{ id: string, owner: object, now: number, limits: object, engine: object }} options
 * @returns {{ server: object, done: Promise<void> }}
 */
export function buildFromUploads({ store, uploads, clock, logger }, input, files, options) {
  const server = serverShell(input, options);
  server.dataBytes = files.reduce((sum, f) => sum + f.size, 0);
  server.progress = { step: 'loading', table: null };
  store.add(server);
  const tables = files.map((file, i) => ({
    name: input.uploads[i].name ?? file.name,
    format: file.kind,
    path: file.path,
    audience: input.uploads[i].audience,
  }));
  const started = clock.now();
  const done = (async () => {
    let failure = null;
    try {
      await loadServerData(
        server,
        { ...input, tables },
        {
          ...options,
          onProgress: (progress) => {
            server.progress = progress;
          },
        },
      );
      if (store.get(server.id) !== server) {
        // Deleted while it was building: nothing may stay on disk.
        await options.engine.drop(server.id);
        return;
      }
      server.audit.append({
        at: clock.now(),
        type: 'server_created',
        actor: actorFromUser(options.owner, 'owner'),
        details: { datasets: server.datasets.size, tools: server.design.tools.length },
      });
      const rows = [...server.datasets.values()].reduce((sum, d) => sum + d.profile.rowCount, 0);
      logger.info('server built from uploads', {
        ...logFields(server),
        rows,
        bytes: server.dataBytes,
        ms: clock.now() - started,
      });
    } catch (error) {
      failure = error;
    } finally {
      await uploads.release(files.map((f) => f.id));
    }
    // Reported only after the uploads are gone, so a failed server has nothing left on disk.
    if (failure) markFailed(server, failure, logger);
  })();
  return { server, done };
}
