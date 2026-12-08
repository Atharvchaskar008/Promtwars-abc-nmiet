import { randomBytes } from 'node:crypto';
import { LIMITS } from '../config.js';
import { errors } from '../errors.js';
import { defaultEngine } from '../engine/table-handle.js';
import { PRESET_IDS } from '../presets/index.js';
import { SYSTEM_OWNER, serverFromPreset } from './server-model.js';

/** Server ids: lowercase, URL-safe, unguessable for user servers. */
export const SERVER_ID = /^[a-z0-9][a-z0-9-]{2,39}$/;

/** Random id for a user server, e.g. `s-6f1c9a0e4b7d2c58a3e1`. */
export const randomServerId = () => `s-${randomBytes(10).toString('hex')}`;

/**
 * In-memory server store. User servers expire `serverTtlMs` after their last activity;
 * system (demo) servers never expire. Expired servers are removed lazily, and a removed
 * server's tables are dropped from the engine in the background.
 * `onRemove(id)` runs when a server is deleted or expires (the control plane forgets it).
 * @param {{ clock: { now(): number }, limits?: object, newId?: () => string, engine?: object, logger?: { warn: Function }, onRemove?: (id: string) => void }} deps
 */
export function createMemoryStore({
  clock,
  limits = LIMITS,
  newId = randomServerId,
  engine = defaultEngine(),
  logger = null,
  onRemove = () => {},
}) {
  const servers = new Map();
  const dropping = new Set();
  const expired = (s) => !s.system && clock.now() - s.lastActivityAt > limits.serverTtlMs;
  const remove = (id) => {
    servers.delete(id);
    onRemove(id);
    const drop = engine
      .drop(id)
      .catch((error) => {
        logger?.warn('could not remove server data', { serverId: id, error: error.message });
      })
      .finally(() => dropping.delete(drop));
    dropping.add(drop);
  };
  const sweep = () => {
    for (const [id, server] of servers) if (expired(server)) remove(id);
  };
  const live = () => {
    sweep();
    return [...servers.values()];
  };

  return {
    /** The table engine that holds every server's data. */
    engine,

    /** A fresh id that is not in use. */
    newId() {
      let id = newId();
      while (servers.has(id)) id = newId();
      return id;
    },

    /**
     * Throws 409 LIMIT_REACHED when the owner or the whole service is at its server cap.
     * @param {{ uid: string, isGuest?: boolean }} owner
     */
    assertCapacity(owner) {
      const all = live().filter((s) => !s.system);
      if (all.length >= limits.maxServersGlobal) {
        throw errors.limitReached('The service is full right now. Try again later.');
      }
      const cap = owner.isGuest ? limits.maxServersPerGuest : limits.maxServersPerUser;
      if (all.filter((s) => s.ownerUid === owner.uid).length >= cap) {
        throw errors.limitReached(
          owner.isGuest
            ? `Guests can have ${cap} servers. Sign in with Google for up to ${limits.maxServersPerUser}.`
            : `You can have ${cap} servers. Delete one to create another.`,
        );
      }
    },

    /** Adds a built server. */
    add(server) {
      if (servers.has(server.id)) throw new Error(`Server id already in use: ${server.id}`);
      servers.set(server.id, server);
      return server;
    },

    /** The live server with this id, or null. */
    get(id) {
      const server = servers.get(id);
      if (!server) return null;
      if (expired(server)) {
        remove(id);
        return null;
      }
      return server;
    },

    /** Records activity, which pushes back expiry. */
    touch(server) {
      server.lastActivityAt = clock.now();
    },

    /** When a server expires (null for demo servers). */
    expiresAt(server) {
      return server.system ? null : server.lastActivityAt + limits.serverTtlMs;
    },

    /** Removes a server and its data; true when it existed. */
    delete(id) {
      if (!servers.has(id)) return false;
      remove(id);
      return true;
    },

    /** Every live server. */
    list: live,

    /** Number of live servers. */
    count() {
      return live().length;
    },

    /** Resolves when data of removed servers has been deleted. */
    async flush() {
      await Promise.all([...dropping]);
    },
  };
}

/**
 * Builds the demo servers (`demo-skyroute`, `demo-glow`, `demo-exchange`) from the presets.
 * They are owned by the system, never expire and are reached only through public endpoints.
 * @param {ReturnType<typeof createMemoryStore>} store
 * @param {{ clock: { now(): number }, limits?: object }} deps
 * @returns {Promise<object[]>} the demo servers
 */
export async function seedDemoServers(store, { clock, limits = LIMITS }) {
  const demos = [];
  for (const id of PRESET_IDS) {
    const server = await serverFromPreset(id, {
      id: `demo-${id}`,
      owner: SYSTEM_OWNER,
      now: clock.now(),
      limits,
      system: true,
      engine: store.engine,
    });
    demos.push(store.add(server));
  }
  return demos;
}
