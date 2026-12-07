import { SYSTEM_OWNER, redesign, serverFromPreset } from '../../src/store/server-model.js';
import { FIXED_NOW } from './setup.js';

const cache = new Map();

/**
 * A built preset server (datasets with audiences, relations, documents and a tool design).
 * Cached per preset: tests must not mutate the returned object; use `freshPresetServer` instead.
 * @param {string} id preset id
 * @returns {object}
 */
export function presetServer(id) {
  if (!cache.has(id)) cache.set(id, freshPresetServer(id));
  return cache.get(id);
}

/**
 * Same as presetServer but always builds a new, mutable copy, optionally with field levels.
 * @param {string} id
 * @param {{ fieldAccess?: Record<string, Record<string, string>> }} [options]
 */
export function freshPresetServer(id, { fieldAccess = {} } = {}) {
  const server = serverFromPreset(id, { id: `test-${id}`, owner: SYSTEM_OWNER, now: FIXED_NOW });
  for (const [name, access] of Object.entries(fieldAccess)) {
    server.datasets.get(name).fieldAccess = access;
  }
  return redesign(server);
}

/** Context for a caller with the given scope. */
export const ctxFor = (scope) => ({
  scope,
  actor: { kind: 'test', label: scope },
  credential: { id: `test-${scope}`, uid: `uid-${scope}` },
  now: FIXED_NOW,
  today: '2026-12-07',
});
