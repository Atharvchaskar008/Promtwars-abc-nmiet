// Write-behind persistence: every few seconds, each user server whose document changed is saved,
// and removed servers are forgotten. Requests never wait for the database, and a database
// failure is logged and retried on the next round, never thrown into a request.
import { createHash } from 'node:crypto';
import { serializeServer } from './persist.js';

const hashOf = (doc) => createHash('sha256').update(JSON.stringify(doc)).digest('hex');

/**
 * @param {{ store: object, backend: { upsert: Function, remove: Function }, logger: { warn: Function } }} deps
 */
export function createSnapshotter({ store, backend, logger }) {
  /** id -> hash of the last saved document */
  const saved = new Map();
  const removed = new Set();
  let chain = Promise.resolve();
  let timer = null;

  async function round() {
    for (const id of [...removed]) {
      try {
        await backend.remove(id);
        removed.delete(id);
        saved.delete(id);
      } catch (error) {
        logger.warn('could not forget server', { serverId: id, error: error.message });
      }
    }
    for (const server of store.list()) {
      if (server.system || server.status === 'building') continue;
      const doc = serializeServer(server);
      const hash = hashOf(doc);
      if (saved.get(server.id) === hash) continue;
      try {
        await backend.upsert(server.id, server.ownerUid, doc);
        saved.set(server.id, hash);
      } catch (error) {
        logger.warn('could not save server', { serverId: server.id, error: error.message });
      }
    }
  }

  return {
    /** Saves what changed now; rounds never overlap. */
    flush() {
      chain = chain.then(round, round);
      return chain;
    },

    /** Marks a server as already saved with this document (after a restore). */
    remember(id, doc) {
      saved.set(id, hashOf(doc));
    },

    /** Queues a removed server to be forgotten on the next round. */
    forget(id) {
      if (saved.has(id)) removed.add(id);
    },

    start(intervalMs = 5000) {
      timer ??= setInterval(() => this.flush(), intervalMs);
      timer.unref?.();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
