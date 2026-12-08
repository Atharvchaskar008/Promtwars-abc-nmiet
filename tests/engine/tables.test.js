import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '../../src/config.js';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { applyPersonalData, detectPersonalData } from '../../src/engine/pii.js';
import { profileDataset } from '../../src/engine/profile.js';
import { quoteIdent, readSql } from '../../src/engine/sql.js';
import { coerceValue } from '../../src/engine/types.js';
import {
  detectRelationsSql,
  materializeTable,
  refreshProfileSql,
  stageCsv,
  stageJson,
  stageRows,
} from '../../src/engine/tables.js';
import { ingestTables } from '../../src/ingest/index.js';
import { PRESET_IDS, loadPreset } from '../../src/presets/index.js';

const TODAY = '2026-12-07';
const engine = createDataEngine();
const dir = await mkdtemp(join(tmpdir(), 'agentcraft-tables-'));
const BIG = { ...LIMITS, maxRows: 1_000_000, maxColumns: 100 };
after(async () => {
  await engine.close();
  await rm(dir, { recursive: true, force: true });
});

let serial = 0;
const serverId = () => `tables-${(serial += 1)}`;

/** Rows of a typed table in the form the tools use, in file order. */
async function typedRows(db, name, profile) {
  const list = profile.columns.map(
    (c) => `${readSql(c.type, quoteIdent(c.name))} AS ${quoteIdent(c.name)}`,
  );
  return db.all(`SELECT ${list.join(', ')} FROM ${db.table(name)} ORDER BY __row`);
}

async function loadRows(table) {
  const id = serverId();
  return engine.use(id, async (db) => {
    await stageRows(db, table.name, table.columns, table.rows);
    const profile = await materializeTable(db, table.name, table.columns, { today: TODAY });
    return { id, profile, rows: await typedRows(db, table.name, profile) };
  });
}

/** The JavaScript profile (with personal data) of a parsed table, the reference for SQL. */
const jsProfile = (table) =>
  applyPersonalData(profileDataset(table, { today: TODAY }), detectPersonalData(table.name, table));

const PRESET_RELATIONS = {
  skyroute: 4,
  glow: 2,
  exchange: 0,
};

for (const presetId of PRESET_IDS) {
  test(`${presetId}: profiles and typed rows match the JavaScript analysis`, async () => {
    const tables = ingestTables(loadPreset(presetId).tables, LIMITS);
    for (const table of tables) {
      const expected = jsProfile(table);
      const { profile, rows } = await loadRows(table);
      assert.deepEqual(profile, expected, table.name);
      const typed = table.rows.map((row) =>
        Object.fromEntries(expected.columns.map((c) => [c.name, coerceValue(c.type, row[c.name])])),
      );
      assert.deepEqual(rows, typed, table.name);
    }
    // Relations need every table in one database.
    const relations = await engine.use(serverId(), async (db) => {
      const datasets = [];
      for (const table of tables) {
        await stageRows(db, table.name, table.columns, table.rows);
        datasets.push({
          name: table.name,
          profile: await materializeTable(db, table.name, table.columns, { today: TODAY }),
        });
      }
      return detectRelationsSql(db, datasets);
    });
    assert.equal(relations.length, PRESET_RELATIONS[presetId]);
    assert.ok(relations.every((r) => r.overlap >= 0.8));
  });
}

test('stages a CSV file with a header that needs normalising', async () => {
  const file = join(dir, 'orders.csv');
  await writeFile(
    file,
    'Order ID,Order Date,Amount (₹),Status\nA-1,05/01/2026,"1,250",paid\nA-2,2026-01-06,980,due\n',
  );
  const result = await engine.use(serverId(), async (db) => {
    const staged = await stageCsv(engine, db, {
      name: 'orders',
      filePath: file,
      delimiter: ',',
      limits: LIMITS,
    });
    const profile = await materializeTable(db, 'orders', staged.columns, { today: TODAY });
    return { staged, profile, rows: await typedRows(db, 'orders', profile) };
  });
  assert.deepEqual(result.staged, {
    columns: ['order_id', 'order_date', 'amount', 'status'],
    rowCount: 2,
  });
  assert.equal(result.profile.primaryKey, 'order_id');
  assert.deepEqual(result.rows[0], {
    order_id: 'A-1',
    order_date: '2026-01-05',
    amount: 1250,
    status: 'paid',
  });
});

test('reads tab-separated files', async () => {
  const file = join(dir, 'tabs.tsv');
  await writeFile(file, 'sku\tqty\nX1\t4\nX2\t7\n');
  const staged = await engine.use(serverId(), (db) =>
    stageCsv(engine, db, { name: 'stock', filePath: file, delimiter: '\t', limits: LIMITS }),
  );
  assert.deepEqual(staged, { columns: ['sku', 'qty'], rowCount: 2 });
});

test('rejects malformed CSV with a readable message', async () => {
  const file = join(dir, 'bad.csv');
  await writeFile(file, 'a,b\n1,2\n3,4,5,6\n7,8\n');
  await assert.rejects(
    engine.use(serverId(), (db) =>
      stageCsv(engine, db, { name: 'bad', filePath: file, delimiter: ',', limits: LIMITS }),
    ),
    (error) =>
      error.code === 'VALIDATION_ERROR' &&
      error.message === 'Invalid CSV: CSV Error on Line: 3' &&
      !error.message.includes(dir),
  );
  const missing = join(dir, 'missing.csv');
  await assert.rejects(
    engine.use(serverId(), (db) =>
      stageCsv(engine, db, { name: 'gone', filePath: missing, delimiter: ',', limits: LIMITS }),
    ),
    (error) => error.code === 'VALIDATION_ERROR',
  );
});

test('rejects empty files, bad headers and oversized shapes', async () => {
  const empty = join(dir, 'empty.csv');
  await writeFile(empty, 'a,b\n');
  const dupes = join(dir, 'dupes.csv');
  await writeFile(dupes, 'Name,name\nx,y\n');
  const wide = join(dir, 'wide.csv');
  await writeFile(wide, 'a,b,c\n1,2,3\n');
  const long = join(dir, 'long.csv');
  await writeFile(long, 'a\n1\n2\n3\n');
  const stage = (file, limits = LIMITS) =>
    engine.use(serverId(), (db) =>
      stageCsv(engine, db, { name: 't', filePath: file, delimiter: ',', limits }),
    );
  await assert.rejects(stage(empty), /The file is empty/);
  await assert.rejects(stage(dupes), /duplicate column "name"/);
  await assert.rejects(stage(wide, { ...LIMITS, maxColumns: 2 }), /Too many columns/);
  await assert.rejects(stage(long, { ...LIMITS, maxRows: 2 }), /Too many rows/);
});

test('stages JSON arrays and newline-delimited objects, keeping nested values as JSON', async () => {
  const array = join(dir, 'items.json');
  await writeFile(
    array,
    JSON.stringify([
      { SKU: 'A1', price: 120.5, tags: ['x', 'y'], active: true },
      { SKU: 'A2', price: 99, tags: [], active: false },
    ]),
  );
  const lines = join(dir, 'events.ndjson');
  await writeFile(lines, '{"id":1,"meta":{"k":"v"}}\n{"id":2,"meta":null}\n');
  const result = await engine.use(serverId(), async (db) => {
    const items = await stageJson(engine, db, { name: 'items', filePath: array, limits: LIMITS });
    const itemRows = await db.all(`SELECT * FROM ${db.table('stage_items')} ORDER BY rowid`);
    const events = await stageJson(engine, db, { name: 'events', filePath: lines, limits: LIMITS });
    const eventRows = await db.all(`SELECT * FROM ${db.table('stage_events')} ORDER BY rowid`);
    return { items, itemRows, events, eventRows };
  });
  assert.deepEqual(result.items, { columns: ['sku', 'price', 'tags', 'active'], rowCount: 2 });
  assert.deepEqual(result.itemRows[0], {
    sku: 'A1',
    price: '120.5',
    tags: '["x","y"]',
    active: 'true',
  });
  assert.deepEqual(result.events.columns, ['id', 'meta']);
  assert.equal(result.eventRows[0].meta, '{"k":"v"}');
  assert.equal(result.eventRows[1].meta, null);
});

test('rejects files that are not JSON tables', async () => {
  const bad = join(dir, 'bad.json');
  await writeFile(bad, '{"a": [1, 2');
  await assert.rejects(
    engine.use(serverId(), (db) =>
      stageJson(engine, db, { name: 'bad', filePath: bad, limits: LIMITS }),
    ),
    (error) => error.code === 'VALIDATION_ERROR' && /^Invalid JSON/.test(error.message),
  );
});

test('refreshes counts, ranges and as-of date after rows change', async () => {
  const table = {
    name: 'sales',
    columns: ['sale_id', 'sold_on', 'amount'],
    rows: [
      { sale_id: '1', sold_on: '2026-11-01', amount: '100' },
      { sale_id: '2', sold_on: '2026-11-20', amount: '250' },
      { sale_id: '3', sold_on: '2026-12-01', amount: '' },
    ],
  };
  const profile = await engine.use(serverId(), async (db) => {
    await stageRows(db, table.name, table.columns, table.rows);
    const dataset = {
      name: 'sales',
      profile: await materializeTable(db, 'sales', table.columns, { today: TODAY }),
    };
    assert.equal(dataset.profile.asOf, '2026-12-01');
    await db.run(`DELETE FROM ${db.table('sales')} WHERE sale_id = '3'`);
    await refreshProfileSql(db, dataset, TODAY);
    return dataset.profile;
  });
  assert.equal(profile.rowCount, 2);
  assert.equal(profile.asOf, '2026-11-20');
  const amount = profile.columns.find((c) => c.name === 'amount');
  assert.deepEqual([amount.min, amount.max, amount.nullPct], [100, 250, 0]);
});

test('profiles a 300k-row file from a sample plus exact SQL statistics, with little heap', async () => {
  const file = join(dir, 'big.csv');
  const lines = ['order_id,region,placed_on,amount,status,repeat_code'];
  const regions = ['North', 'South', 'East', 'West'];
  for (let i = 1; i <= 300_000; i += 1) {
    const day = String((i % 28) + 1).padStart(2, '0');
    lines.push(
      `${i},${regions[i % 4]},2026-0${(i % 9) + 1}-${day},${(i % 997) + 0.5},${i % 50 === 0 ? 'refunded' : 'paid'},${i % 150_000}`,
    );
  }
  await writeFile(file, `${lines.join('\n')}\n`);
  lines.length = 0;
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed;
  const { staged, profile, rowCount } = await engine.use(serverId(), async (db) => {
    const result = await stageCsv(engine, db, {
      name: 'orders',
      filePath: file,
      delimiter: ',',
      limits: BIG,
    });
    const profiled = await materializeTable(db, 'orders', result.columns, {
      today: TODAY,
      rowCount: result.rowCount,
    });
    const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${db.table('orders')}`);
    return { staged: result, profile: profiled, rowCount: n };
  });
  const grown = (process.memoryUsage().heapUsed - before) / 1024 / 1024;
  assert.ok(grown < 64, `heap grew ${grown.toFixed(1)} MB`);
  assert.equal(staged.rowCount, 300_000);
  assert.equal(rowCount, 300_000);
  assert.equal(profile.rowCount, 300_000);
  const byName = Object.fromEntries(profile.columns.map((c) => [c.name, c]));
  assert.equal(profile.primaryKey, 'order_id');
  assert.equal(byName.order_id.type, 'id');
  assert.equal(byName.order_id.unique, true);
  assert.equal(byName.order_id.distinct, 300_000);
  assert.deepEqual(byName.region.values, ['East', 'North', 'South', 'West']);
  assert.deepEqual(byName.status.values, ['paid', 'refunded']);
  assert.equal(byName.placed_on.type, 'date');
  assert.deepEqual([byName.placed_on.min, byName.placed_on.max], ['2026-01-01', '2026-09-28']);
  assert.deepEqual([byName.amount.min, byName.amount.max], [0.5, 996.5]);
  // Unique in any sample of 20k rows, but every value appears twice in the file: not a key.
  assert.notEqual(byName.repeat_code.type, 'id');
  assert.equal(byName.repeat_code.unique, false);
  assert.equal(profile.asOf, '2026-09-28');
});
