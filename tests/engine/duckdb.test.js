import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aliasFor, createDataEngine, csvDelimiter, plainRow } from '../../src/engine/duckdb.js';

const dir = await mkdtemp(join(tmpdir(), 'agentcraft-engine-'));
after(() => rm(dir, { recursive: true, force: true }));

test('aliases are safe identifiers and rows are JSON-safe', () => {
  assert.equal(aliasFor('srv-1a2b'), 'db_srv_1a2b');
  const at = new Date('2026-12-07T06:30:00.000Z');
  assert.deepEqual(plainRow({ n: 5n, big: 2n ** 60n, at, s: 'x', none: null }), {
    n: 5,
    big: '1152921504606846976',
    at: '2026-12-07T06:30:00.000Z',
    s: 'x',
    none: null,
  });
});

test('in memory: tables live per server and vanish when dropped', async () => {
  const engine = createDataEngine();
  try {
    assert.equal(await engine.exists('a'), false);
    await engine.use('a', async (db) => {
      await db.run(`CREATE TABLE ${db.table('t')} (x INTEGER, label VARCHAR)`);
      await db.run(`INSERT INTO ${db.table('t')} VALUES (?, ?), (?, ?)`, [1, 'one', 2, 'two']);
    });
    await engine.use('b', (db) => db.run(`CREATE TABLE ${db.table('t')} (x INTEGER)`));
    const rows = await engine.use('a', (db) => db.all(`SELECT * FROM ${db.table('t')} ORDER BY x`));
    assert.deepEqual(rows, [
      { x: 1, label: 'one' },
      { x: 2, label: 'two' },
    ]);
    assert.equal(
      (await engine.use('b', (db) => db.all(`SELECT count(*) AS n FROM ${db.table('t')}`)))[0].n,
      0,
    );
    assert.equal(await engine.exists('a'), true);
    await engine.drop('a');
    assert.equal(await engine.exists('a'), false);
    await engine.drop('never-made');
    const fresh = await engine.use('a', (db) =>
      db.all(
        `SELECT count(*) AS n FROM information_schema.tables WHERE table_catalog = '${db.alias}'`,
      ),
    );
    assert.equal(fresh[0].n, 0);
  } finally {
    await engine.close();
    await engine.close();
  }
});

test('bound values cannot change the statement', async () => {
  const engine = createDataEngine();
  try {
    const hostile = "x'); DROP TABLE t; --";
    await engine.use('s', async (db) => {
      await db.run(`CREATE TABLE ${db.table('t')} (v VARCHAR)`);
      await db.run(`INSERT INTO ${db.table('t')} VALUES (?)`, [hostile]);
      const [row] = await db.all(`SELECT v FROM ${db.table('t')} WHERE v = ?`, [hostile]);
      assert.equal(row.v, hostile);
    });
    // A quote in a table name is escaped, not interpreted.
    await engine.use('s', (db) => db.run(`CREATE TABLE ${db.table('a"b')} (v VARCHAR)`));
    const [{ n }] = await engine.use('s', (db) =>
      db.all(`SELECT count(*) AS n FROM ${db.table('t')}`),
    );
    assert.equal(n, 1);
  } finally {
    await engine.close();
  }
});

test('a transaction rolls back when the work fails', async () => {
  const engine = createDataEngine();
  try {
    await engine.use('tx', (db) => db.run(`CREATE TABLE ${db.table('t')} (v INTEGER)`));
    await assert.rejects(
      engine.use(
        'tx',
        async (db) => {
          await db.run(`INSERT INTO ${db.table('t')} VALUES (1)`);
          throw new Error('stop');
        },
        { transaction: true },
      ),
      /stop/,
    );
    await engine.use('tx', (db) => db.run(`INSERT INTO ${db.table('t')} VALUES (2)`), {
      transaction: true,
    });
    const rows = await engine.use('tx', (db) => db.all(`SELECT v FROM ${db.table('t')}`));
    assert.deepEqual(rows, [{ v: 2 }]);
  } finally {
    await engine.close();
  }
});

test('on disk: databases persist, idle ones are detached, drop deletes the files', async () => {
  const logs = [];
  const options = { dataDir: dir, maxAttached: 1, logger: { info: (m) => logs.push(m) } };
  const engine = createDataEngine(options);
  await engine.use('one', async (db) => {
    await db.run(`CREATE TABLE ${db.table('t')} (v VARCHAR)`);
    const appender = await db.appender('t');
    appender.appendVarchar('kept');
    appender.endRow();
    appender.closeSync();
  });
  await engine.use('two', (db) => db.run(`CREATE TABLE ${db.table('t')} (v VARCHAR)`));
  // 'one' was detached to stay within maxAttached; using it again re-attaches the file.
  const rows = await engine.use('one', (db) => db.all(`SELECT v FROM ${db.table('t')}`));
  assert.deepEqual(rows, [{ v: 'kept' }]);
  const [limits] = await engine.use('one', (db) =>
    db.all(
      "SELECT current_setting('max_temp_directory_size') AS temp, current_setting('temp_directory') AS dir",
    ),
  );
  assert.equal(limits.temp, '3.7 GiB'); // 4 GB keeps spills from filling the data disk
  assert.match(limits.dir, /_tmp$/);
  assert.equal(await engine.exists('one'), true);
  await engine.close();
  assert.deepEqual(logs, ['table engine closed']);

  const reopened = createDataEngine(options);
  try {
    const again = await reopened.use('one', (db) => db.all(`SELECT v FROM ${db.table('t')}`));
    assert.deepEqual(again, [{ v: 'kept' }]);
    await reopened.drop('one');
    assert.equal(await reopened.exists('one'), false);
  } finally {
    await reopened.close();
  }
});

test('describes JSON columns; only known CSV delimiters reach SQL', async () => {
  const engine = createDataEngine();
  assert.deepEqual([',', ';', '|', '\t'].map(csvDelimiter), [',', ';', '|', '\\t']);
  assert.throws(() => csvDelimiter("'"), /Unsupported delimiter/);
  const json = join(dir, 'h.json');
  await writeFile(json, '[{"a":1,"b":"x"}]');
  try {
    assert.deepEqual(await engine.jsonColumns(json), [
      { name: 'a', type: 'BIGINT' },
      { name: 'b', type: 'VARCHAR' },
    ]);
    assert.equal(engine.toPath('C:\\data\\x.csv'), 'C:/data/x.csv');
  } finally {
    await engine.close();
  }
});
