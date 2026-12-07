import { randomBytes } from 'node:crypto';
import { LIMITS } from '../config.js';
import { errors } from '../errors.js';
import { PRESET_IDS } from '../presets/index.js';
import { SYSTEM_OWNER, serverFromPreset } from './server-model.js';

/** Server ids: lowercase, URL-safe, unguessable for user servers. */
export const SERVER_ID = /^[a-z0-9][a-z0-9-]{2,39}$/;

/** Random id for a user server, e.g. `s-6f1c9a0e4b7d2c58a3e1`. */
export const randomServerId = () => `s-${randomBytes(10).toString('hex')}`;

/**
 * In-memory server store. User servers expire `serverTtlMs` after their last activity;
 * system (demo) servers never expire. Expired servers are removed lazily.
 * @param {{ clock: { now(): number }, limits?: object, newId?: () => string }} deps
 */
export function createMemoryStore({ clock, limits = LIMITS, newId = randomServerId }) {
  const servers = new Map();
  const expired = (s) => !s.system && clock.now() - s.lastActivityAt > limits.serverTtlMs;
  const sweep = () => {
    for (const [id, server] of servers) if (expired(server)) servers.delete(id);
  };
  const live = () => {
    sweep();
    return [...servers.values()];
  };

  return {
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
        servers.delete(id);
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

    /** Removes a server; true when it existed. */
    delete(id) {
      return servers.delete(id);
    },

    /** Every live server. */
    list: live,

    /** Number of live servers. */
    count() {
      return live().length;
    },
  };
}

/**
 * Builds the demo servers (`demo-skyroute`, `demo-glow`, `demo-exchange`) from the presets.
 * They are owned by the system, never expire and are reached only through public endpoints.
 * @param {ReturnType<typeof createMemoryStore>} store
 * @param {{ clock: { now(): number }, limits?: object }} deps
 * @returns {object[]} the demo servers
 */
export function seedDemoServers(store, { clock, limits = LIMITS }) {
  return PRESET_IDS.map((id) =>
    store.add(
      serverFromPreset(id, {
        id: `demo-${id}`,
        owner: SYSTEM_OWNER,
        now: clock.now(),
        limits,
        system: true,
      }),
    ),
  );
}
