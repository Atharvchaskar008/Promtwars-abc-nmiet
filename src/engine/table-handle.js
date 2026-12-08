// Links each dataset object to its table in the engine. The link is kept outside the dataset
// (a WeakMap), so it never shows up when a server is serialised and needs no cleanup.
import { createDataEngine } from './duckdb.js';

const handles = new WeakMap();
const writeQueues = new Map();
let shared = null;

/** The process-wide in-memory engine used when no engine is given (tests, scripts). */
export const defaultEngine = () => (shared ??= createDataEngine({ threads: 1 }));

/**
 * Links a dataset to its server's database.
 * @param {object} dataset
 * @param {{ engine: object, serverId: string }} handle
 * @returns {object} the dataset
 */
export function attachTable(dataset, { engine, serverId }) {
  handles.set(dataset, { engine, serverId });
  return dataset;
}

const handleOf = (dataset) => {
  const handle = handles.get(dataset);
  if (!handle) throw new Error(`Dataset "${dataset?.name}" has no table`);
  return handle;
};

/**
 * Runs `work` with the database that holds the dataset (and every other table of its server).
 * @template T
 * @param {object} dataset
 * @param {(db: object) => Promise<T>} work
 * @param {{ transaction?: boolean }} [options]
 * @returns {Promise<T>}
 */
export function useTable(dataset, work, options) {
  const { engine, serverId } = handleOf(dataset);
  return engine.use(serverId, work, options);
}

/**
 * Runs `work` after every earlier write to the same server has finished, so a check and the
 * write that depends on it never interleave with another write.
 * @template T
 * @param {object} dataset
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export function queueWrite(dataset, work) {
  const { serverId } = handleOf(dataset);
  const previous = writeQueues.get(serverId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.then(
    () => {},
    () => {},
  );
  writeQueues.set(serverId, settled);
  settled.then(() => {
    if (writeQueues.get(serverId) === settled) writeQueues.delete(serverId);
  });
  return next;
}
