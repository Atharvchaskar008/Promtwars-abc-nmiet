import { recordByKey } from '../../src/engine/executors/search.js';
import { selectList } from '../../src/engine/sql.js';
import { useTable } from '../../src/engine/table-handle.js';
import { SYSTEM_OWNER, redesign, serverFromPreset } from '../../src/store/server-model.js';
import { FIXED_NOW } from './setup.js';

const cache = new Map();
let built = 0;

/**
 * A built preset server (datasets with audiences, relations, documents and a tool design).
 * Cached per preset: tests must not mutate the returned object; use `freshPresetServer` instead.
 * @param {string} id preset id
 * @returns {Promise<object>}
 */
export function presetServer(id) {
  if (!cache.has(id)) cache.set(id, buildPreset(id, `test-${id}`));
  return cache.get(id);
}

async function buildPreset(presetId, id, fieldAccess = {}) {
  const server = await serverFromPreset(presetId, { id, owner: SYSTEM_OWNER, now: FIXED_NOW });
  for (const [name, access] of Object.entries(fieldAccess)) {
    server.datasets.get(name).fieldAccess = access;
  }
  return redesign(server);
}

/**
 * Same as presetServer but always builds a new, mutable copy (with its own tables), optionally
 * with field levels.
 * @param {string} id
 * @param {{ fieldAccess?: Record<string, Record<string, string>> }} [options]
 * @returns {Promise<object>}
 */
export function freshPresetServer(id, { fieldAccess = {} } = {}) {
  built += 1;
  return buildPreset(id, `test-${id}-${built}`, fieldAccess);
}

/**
 * Every row of a dataset, in file order, as the tools read them.
 * @param {object} dataset
 * @returns {Promise<object[]>}
 */
export const rowsOf = (dataset) =>
  useTable(dataset, (db) =>
    db.all(
      `SELECT ${selectList(dataset.profile.columns)} FROM ${db.table(dataset.name)} ORDER BY __row`,
    ),
  );

/**
 * One record by primary key, as the tools read it, or null.
 * @param {object} dataset
 * @param {unknown} key
 * @returns {Promise<object | null>}
 */
export const recordOf = (dataset, key) => useTable(dataset, (db) => recordByKey(db, dataset, key));

/** Context for a caller with the given scope. */
export const ctxFor = (scope) => ({
  scope,
  actor: { kind: 'test', label: scope },
  credential: { id: `test-${scope}`, uid: `uid-${scope}` },
  now: FIXED_NOW,
  today: '2026-12-07',
});
