// The table engine: one embedded DuckDB per process. Each server's tables live in their own
// database, a file under DATA_DIR/<serverId>/data.duckdb (or in memory when DATA_DIR is unset,
// as in tests), attached on first use. Rows never live in JavaScript memory; tools run SQL.
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { quoteIdent } from './sql.js';

const CSV_DELIMITERS = new Set([',', ';', '\t', '|']);

/** Database alias for a server id (ids are `[a-z0-9-]`, checked by the store). */
export const aliasFor = (serverId) => `db_${String(serverId).replace(/[^a-z0-9]/gi, '_')}`;

/** A JSON-safe copy of a result row: BIGINT becomes a number (or text when too large). */
export function plainRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'bigint') {
      out[key] = Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
    } else if (value instanceof Date) {
      out[key] = value.toISOString();
    } else {
      out[key] = value;
    }
  }
  return out;
}

const toPath = (path) => path.replaceAll('\\', '/');

/**
 * A CSV delimiter as the body of a DuckDB string literal, from a fixed allowlist.
 * @param {string} delimiter
 * @returns {string}
 */
export function csvDelimiter(delimiter) {
  if (!CSV_DELIMITERS.has(delimiter)) throw new Error('Unsupported delimiter');
  return delimiter === '\t' ? '\\t' : delimiter;
}

/**
 * Creates the engine. DuckDB starts on first use, so creating it is synchronous.
 * @param {{ dataDir?: string | null, memoryLimit?: string, threads?: number, maxAttached?: number, maxTempSize?: string, logger?: { warn: Function } }} [options]
 */
export function createDataEngine({
  dataDir = null,
  memoryLimit = '256MB',
  threads = 2,
  maxAttached = 32,
  maxTempSize = '4GB',
  logger = null,
} = {}) {
  let instancePromise = null;
  /** alias -> { lastUsed, inUse } */
  const attached = new Map();
  let attaching = Promise.resolve();

  const instance = () => {
    instancePromise ??= (async () => {
      const options = {
        memory_limit: memoryLimit,
        threads: String(threads),
        TimeZone: 'UTC',
        autoinstall_known_extensions: 'false',
      };
      if (dataDir) {
        // Big loads spill to disk; the cap keeps uploads and databases room on the data disk.
        await mkdir(join(dataDir, '_tmp'), { recursive: true });
        options.temp_directory = toPath(join(dataDir, '_tmp'));
        options.max_temp_directory_size = maxTempSize;
      }
      return DuckDBInstance.create(':memory:', options);
    })();
    return instancePromise;
  };

  const fileFor = (serverId) => (dataDir ? join(dataDir, serverId, 'data.duckdb') : null);

  async function detachIdle(connection) {
    if (!dataDir || attached.size <= maxAttached) return;
    const idle = [...attached.entries()]
      .filter(([, entry]) => entry.inUse === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [alias] of idle.slice(0, attached.size - maxAttached)) {
      await connection.run(`DETACH ${quoteIdent(alias)}`);
      attached.delete(alias);
    }
  }

  async function ensureAttached(connection, serverId) {
    const alias = aliasFor(serverId);
    // Serialise ATTACH/DETACH so two requests never attach the same database twice.
    const step = attaching.then(async () => {
      if (attached.has(alias)) return;
      const file = fileFor(serverId);
      if (file) await mkdir(join(dataDir, serverId), { recursive: true });
      const source = file ? toPath(file) : ':memory:';
      await connection.run(`ATTACH '${source.replaceAll("'", "''")}' AS ${quoteIdent(alias)}`);
      attached.set(alias, { lastUsed: Date.now(), inUse: 0 });
      await detachIdle(connection);
    });
    attaching = step.catch(() => {});
    await step;
    return alias;
  }

  /**
   * Runs `work` with one connection and the server's database attached.
   * @template T
   * @param {string} serverId
   * @param {(db: { table: (name: string) => string, all: (sql: string, params?: unknown[]) => Promise<object[]>, run: (sql: string, params?: unknown[]) => Promise<void>, appender: (table: string) => Promise<object>, alias: string }) => Promise<T>} work
   * @param {{ transaction?: boolean }} [options]
   * @returns {Promise<T>}
   */
  async function use(serverId, work, { transaction = false } = {}) {
    const connection = await (await instance()).connect();
    let alias = null;
    try {
      alias = await ensureAttached(connection, serverId);
      const entry = attached.get(alias);
      entry.inUse += 1;
      entry.lastUsed = Date.now();
      const db = {
        alias,
        table: (name) => `${quoteIdent(alias)}.main.${quoteIdent(name)}`,
        all: async (sql, params) => {
          const reader = await connection.runAndReadAll(sql, params);
          return reader.getRowObjectsJS().map(plainRow);
        },
        run: async (sql, params) => {
          await connection.run(sql, params);
        },
        appender: (name) => connection.createAppender(name, 'main', alias),
      };
      if (!transaction) return await work(db);
      await connection.run('BEGIN TRANSACTION');
      try {
        const result = await work(db);
        await connection.run('COMMIT');
        return result;
      } catch (error) {
        await connection.run('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      const entry = alias ? attached.get(alias) : null;
      if (entry) entry.inUse -= 1;
      connection.closeSync();
    }
  }

  /**
   * Describes a JSON file's columns (array of objects or newline-delimited objects).
   * @param {string} filePath
   * @returns {Promise<{ name: string, type: string }[]>}
   */
  async function jsonColumns(filePath) {
    const connection = await (await instance()).connect();
    try {
      const reader = await connection.runAndReadAll(
        `DESCRIBE SELECT * FROM read_json(?, format = 'auto', maximum_object_size = 16777216)`,
        [toPath(filePath)],
      );
      return reader
        .getRowObjectsJS()
        .map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
    } finally {
      connection.closeSync();
    }
  }

  /**
   * Removes a server's database and files. Safe to call for unknown ids.
   * @param {string} serverId
   */
  async function drop(serverId) {
    const alias = aliasFor(serverId);
    if (attached.has(alias)) {
      const connection = await (await instance()).connect();
      try {
        await (attaching = attaching.then(() =>
          connection.run(`DETACH ${quoteIdent(alias)}`).catch(() => {}),
        ));
      } finally {
        connection.closeSync();
      }
      attached.delete(alias);
    }
    if (dataDir) await rm(join(dataDir, serverId), { recursive: true, force: true });
  }

  /**
   * Whether a server's data is present: its file exists (or, in memory, it is attached).
   * @param {string} serverId
   */
  async function exists(serverId) {
    const file = fileFor(serverId);
    if (!file) return attached.has(aliasFor(serverId));
    try {
      return (await stat(file)).isFile();
    } catch {
      return false;
    }
  }

  async function close() {
    if (!instancePromise) return;
    const db = await instancePromise;
    instancePromise = null;
    attached.clear();
    db.closeSync?.();
    logger?.info?.('table engine closed');
  }

  return { dataDir, use, jsonColumns, drop, exists, close, toPath };
}
