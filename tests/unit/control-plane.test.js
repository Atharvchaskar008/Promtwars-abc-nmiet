import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../src/config.js';
import { runTool } from '../../src/engine/envelope.js';
import { DATA_MISSING, startControlPlane } from '../../src/store/control-plane.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { serializeServer } from '../../src/store/persist.js';
import { MIGRATION, createPgBackend, poolOptions } from '../../src/store/postgres.js';
import { createSnapshotter } from '../../src/store/snapshot.js';
import { serverFromPreset } from '../../src/store/server-model.js';
import { ctxFor } from '../helpers/servers.js';
import { TEST_ENV, testClock } from '../helpers/setup.js';

const owner = { uid: 'uid-owner', email: 'owner@acme.example', isGuest: false };

/** A stand-in for `pg.Pool`: records every statement; SELECT returns `saved` documents. */
function fakePool(saved = [], { failWrites = false } = {}) {
  const pool = {
    options: null,
    statements: [],
    ended: false,
    async query(sql, params = []) {
      pool.statements.push({ sql: sql.trim().split(/\s+/).slice(0, 2).join(' '), params });
      if (failWrites && /^(INSERT|DELETE)/.test(sql)) throw new Error('connection reset');
      if (sql.startsWith('SELECT')) return { rows: saved.map((doc) => ({ doc })) };
      return { rows: [] };
    },
    async end() {
      pool.ended = true;
    },
  };
  return pool;
}
const verbs = (pool) => pool.statements.map((s) => s.sql);
const logger = () => {
  const lines = [];
  return { lines, info: (msg) => lines.push(msg), warn: (msg) => lines.push(msg) };
};

test('TLS is verified for remote databases, whatever the URL says', () => {
  const neon = poolOptions(
    'postgresql://u:p@ep-x.aws.neon.tech/db?sslmode=require&channel_binding=require',
  );
  assert.deepEqual(neon.ssl, { rejectUnauthorized: true });
  assert.equal(neon.max, 3);
  assert.ok(!neon.connectionString.includes('sslmode'));
  assert.ok(neon.connectionString.includes('channel_binding=require'));
  assert.deepEqual(poolOptions('postgres://u:p@db.example/db?sslmode=disable').ssl, {
    rejectUnauthorized: true,
  });
  assert.equal(poolOptions('postgres://u:p@localhost:5432/db').ssl, false);
  assert.deepEqual(poolOptions('postgres://u:p@127.0.0.1/db?sslmode=require').ssl, {
    rejectUnauthorized: true,
  });
});

test('DATABASE_URL is optional and must be a Postgres URL', () => {
  assert.equal(loadConfig(TEST_ENV).databaseUrl, null);
  assert.equal(
    loadConfig({ ...TEST_ENV, DATABASE_URL: 'postgresql://u:p@h/db' }).databaseUrl,
    'postgresql://u:p@h/db',
  );
  assert.throws(
    () => loadConfig({ ...TEST_ENV, DATABASE_URL: 'mysql://u:p@h/db' }),
    /DATABASE_URL/,
  );
});

test('the table is created once; saves happen only when a server changed', async () => {
  const pool = fakePool();
  const backend = createPgBackend({
    url: 'postgres://u:p@localhost/db',
    createPool: (o) => {
      pool.options = o;
      return pool;
    },
  });
  const clock = testClock();
  const store = createMemoryStore({ clock, onRemove: (id) => snapshots.forget(id) });
  const snapshots = createSnapshotter({ store, backend, logger: logger() });
  const server = store.add(
    await serverFromPreset('glow', { id: 'test-cp-save', owner, now: clock.now() }),
  );
  await snapshots.flush();
  await snapshots.flush();
  assert.deepEqual(verbs(pool), ['CREATE TABLE', 'INSERT INTO']);
  assert.equal(pool.statements[0].sql, 'CREATE TABLE');
  assert.equal(pool.options.ssl, false);
  const [id, uid, doc] = pool.statements[1].params;
  assert.deepEqual([id, uid], ['test-cp-save', 'uid-owner']);
  assert.equal(JSON.parse(doc).name, server.name);

  store.touch(server);
  clock.advance(1000);
  store.touch(server);
  await snapshots.flush();
  assert.deepEqual(verbs(pool).slice(2), ['INSERT INTO'], 'activity changes the document');

  assert.equal(store.delete('test-cp-save'), true);
  await snapshots.flush();
  await snapshots.flush();
  assert.deepEqual(verbs(pool).slice(3), ['DELETE FROM']);
  assert.deepEqual(pool.statements.at(-1).params, ['test-cp-save']);
  assert.ok(MIGRATION.includes('doc jsonb NOT NULL'));
  await store.flush();
});

test('database errors are logged and retried, never thrown', async () => {
  const pool = fakePool([], { failWrites: true });
  const log = logger();
  const backend = createPgBackend({ url: 'postgres://u:p@localhost/db', createPool: () => pool });
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const snapshots = createSnapshotter({ store, backend, logger: log });
  store.add(await serverFromPreset('glow', { id: 'test-cp-fail', owner, now: clock.now() }));
  await snapshots.flush();
  await snapshots.flush();
  assert.deepEqual(log.lines, ['could not save server', 'could not save server']);
  snapshots.remember('test-cp-fail', {});
  snapshots.forget('test-cp-fail');
  await snapshots.flush();
  assert.ok(log.lines.includes('could not forget server'));
  snapshots.start(60_000);
  snapshots.start(60_000);
  snapshots.stop();
  snapshots.stop();
  store.delete('test-cp-fail');
  await store.flush();
});

test('boot restores saved servers; ones whose tables are gone say so in every tool', async () => {
  const clock = testClock();
  const first = createMemoryStore({ clock });
  const kept = await serverFromPreset('glow', { id: 'test-cp-kept', owner, now: clock.now() });
  const gone = await serverFromPreset('exchange', { id: 'test-cp-gone', owner, now: clock.now() });
  const building = { ...serializeServer(kept), id: 'test-cp-building', status: 'building' };
  const saved = [serializeServer(kept), serializeServer(gone), building, { id: 'broken' }];
  await first.engine.drop('test-cp-gone');

  const pool = fakePool(saved);
  const log = logger();
  const store = createMemoryStore({ clock, engine: first.engine });
  const plane = await startControlPlane({
    url: 'postgresql://u:p@ep-x.neon.tech/db?sslmode=require',
    store,
    engine: first.engine,
    logger: log,
    createPool: () => pool,
    intervalMs: 60_000,
  });
  assert.deepEqual([plane.restored, plane.missing], [3, 1]);
  assert.ok(log.lines.includes('could not restore server'));
  assert.equal(store.get('test-cp-kept').status, 'ready');
  const missing = store.get('test-cp-gone');
  assert.equal(missing.status, 'data_missing');
  assert.equal(missing.error, DATA_MISSING);
  const about = missing.design.byName.get('about_server');
  const answer = await runTool(missing, about, {}, ctxFor('staff'));
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /cleared when the host restarted/);
  assert.equal(store.get('test-cp-building').status, 'failed');

  const before = pool.statements.length;
  await plane.flush();
  assert.deepEqual(
    pool.statements.slice(before).map((s) => s.params[0]),
    ['test-cp-gone', 'test-cp-building'],
    'only servers whose state changed on restore are saved again',
  );
  store.touch(store.get('test-cp-kept'));
  clock.advance(5);
  store.touch(store.get('test-cp-kept'));
  await plane.stop();
  assert.equal(pool.statements.at(-1).params[0], 'test-cp-kept', 'shutdown saves the last changes');
  assert.equal(pool.ended, true);
  plane.forget('test-cp-kept');
  for (const id of ['test-cp-kept', 'test-cp-building']) store.delete(id);
  await store.flush();
});
