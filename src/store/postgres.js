// Control-plane storage in Postgres: one row per server holding its JSON document (see
// persist.js). Table data never goes here. The pool factory is injected so tests use a fake.
import pg from 'pg';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export const MIGRATION = `CREATE TABLE IF NOT EXISTS servers (
  id text PRIMARY KEY,
  owner_uid text NOT NULL,
  doc jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
)`;

/**
 * Pool options for a database URL: verified TLS unless the database is on this machine. The
 * `sslmode` query parameter is replaced by the explicit setting, so it cannot weaken it.
 * @param {string} url
 * @returns {{ connectionString: string, ssl: false | { rejectUnauthorized: true }, max: number }}
 */
export function poolOptions(url) {
  const parsed = new URL(url);
  const local =
    LOCAL_HOSTS.has(parsed.hostname) && parsed.searchParams.get('sslmode') !== 'require';
  parsed.searchParams.delete('sslmode');
  return {
    connectionString: parsed.toString(),
    ssl: local ? false : { rejectUnauthorized: true },
    max: 3,
  };
}

/**
 * Creates the Postgres backend. The table is created on first use.
 * @param {{ url: string, logger?: { info?: Function }, createPool?: (options: object) => { query: Function, end: Function } }} deps
 */
export function createPgBackend({ url, logger = null, createPool = (o) => new pg.Pool(o) }) {
  const pool = createPool(poolOptions(url));
  let ready = null;
  const migrate = () => {
    ready ??= pool.query(MIGRATION).then(() => logger?.info?.('control-plane table ready'));
    return ready;
  };

  return {
    /** Every saved server document. */
    async loadAll() {
      await migrate();
      const { rows } = await pool.query('SELECT doc FROM servers ORDER BY updated_at');
      return rows.map((row) => row.doc);
    },

    /** Saves one server's document. */
    async upsert(id, ownerUid, doc) {
      await migrate();
      await pool.query(
        'INSERT INTO servers (id, owner_uid, doc, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (id) DO UPDATE SET owner_uid = EXCLUDED.owner_uid, doc = EXCLUDED.doc, updated_at = now()',
        [id, ownerUid, JSON.stringify(doc)],
      );
    },

    /** Forgets a server. */
    async remove(id) {
      await migrate();
      await pool.query('DELETE FROM servers WHERE id = $1', [id]);
    },

    async close() {
      await pool.end();
    },
  };
}
