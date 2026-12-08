import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '../../src/config.js';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { runTool } from '../../src/engine/envelope.js';
import { aggregateRecords } from '../../src/engine/executors/aggregate.js';
import { getRecord, searchRecords } from '../../src/engine/executors/search.js';
import { attachTable } from '../../src/engine/table-handle.js';
import { materializeTable, stageCsv } from '../../src/engine/tables.js';
import { ctxFor, freshPresetServer, recordOf, rowsOf } from '../helpers/servers.js';

const editor = ctxFor('editor');
const staff = ctxFor('staff');
const HOSTILE = [
  "x' OR '1'='1",
  "'); DROP TABLE complaints; --",
  'C-101" OR 1=1 --',
  "%' UNION SELECT * FROM duckdb_tables() --",
];
const call = (server, name, args, ctx = editor) =>
  runTool(server, server.design.byName.get(name), args, ctx);

test('hostile search text, filters and keys match nothing and leave the table intact', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const before = await rowsOf(complaints);
  for (const text of HOSTILE) {
    const found = await searchRecords(complaints, { query: text }, staff);
    assert.equal(found.rowsMatched, 0, text);
    const filtered = await searchRecords(complaints, { filters: { status: text } }, staff);
    assert.equal(filtered.rowsMatched, 0, text);
    await assert.rejects(() => getRecord(server, complaints, text, staff), /No complaint/);
  }
  assert.deepEqual(await rowsOf(complaints), before);
});

test('a hostile value written through a confirmed change is stored as plain text', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const before = await rowsOf(complaints);
  const notes = HOSTILE.join(' ');
  const proposed = await call(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { notes },
  });
  assert.equal(proposed.isError, undefined, proposed.content[0].text);
  const changeId = proposed.structuredContent.data[0].change_id;
  const confirmed = await call(server, 'confirm_change', { change_id: changeId });
  assert.equal(confirmed.isError, undefined, confirmed.content[0].text);
  const after = await rowsOf(complaints);
  assert.equal(after.length, before.length, 'no extra or missing rows');
  assert.equal((await recordOf(complaints, 'C-101')).notes, notes);
  const others = (rows) => rows.filter((r) => r.complaint_id !== 'C-101');
  assert.deepEqual(others(after), others(before));
});

test('hidden columns never appear, even when asked for by name', async () => {
  const server = await freshPresetServer('skyroute', {
    fieldAccess: { customers: { phone: 'hidden', city: 'hidden' } },
  });
  const customers = server.datasets.get('customers');
  const [first] = await rowsOf(customers);
  const listed = await searchRecords(customers, { limit: 50 }, staff);
  const record = await getRecord(server, customers, first.customer_id, staff);
  for (const row of [...listed.data, ...record.data]) {
    assert.ok(!('phone' in row) && !('city' in row));
  }
  const byCity = await searchRecords(customers, { query: first.city }, staff);
  assert.ok(byCity.data.every((row) => !('city' in row)));
  await assert.rejects(
    () => searchRecords(customers, { filters: { city: first.city } }, staff),
    /cannot filter/,
  );
  await assert.rejects(
    () => searchRecords(customers, { sort_by: 'phone' }, staff),
    /cannot sort|not available|Unknown/i,
  );
  await assert.rejects(
    () => aggregateRecords(customers, { group_by: 'city' }, staff),
    /cannot group/,
  );
});

test('an aggregate over 300k rows returns exact totals in under 2 s', async (t) => {
  const engine = createDataEngine();
  const dir = await mkdtemp(join(tmpdir(), 'agentcraft-big-'));
  t.after(async () => {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  });
  const regions = ['North', 'South', 'East', 'West'];
  const expected = new Map(regions.map((r) => [r, { count: 0, cents: 0 }]));
  const lines = ['order_id,region,placed_on,amount'];
  for (let i = 1; i <= 300_000; i += 1) {
    const region = regions[i % 4];
    const cents = (i % 997) * 100 + 25;
    lines.push(
      `${i},${region},2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')},${cents / 100}`,
    );
    expected.get(region).count += 1;
    expected.get(region).cents += cents;
  }
  const file = join(dir, 'orders.csv');
  await writeFile(file, `${lines.join('\n')}\n`);
  const limits = { ...LIMITS, maxRows: 1_000_000 };
  const profile = await engine.use('big-orders', async (db) => {
    const staged = await stageCsv(engine, db, {
      name: 'orders',
      filePath: file,
      delimiter: ',',
      limits,
    });
    return materializeTable(db, 'orders', staged.columns, {
      today: '2026-12-07',
      rowCount: staged.rowCount,
    });
  });
  const orders = attachTable(
    { name: 'orders', audience: 'staff', version: 1, profile, shapes: [] },
    { engine, serverId: 'big-orders' },
  );
  const started = performance.now();
  const result = await aggregateRecords(
    orders,
    { metric: 'sum', field: 'amount', group_by: 'region' },
    staff,
  );
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 2000, `took ${elapsed.toFixed(0)} ms`);
  assert.equal(result.data.length, 4);
  for (const row of result.data) {
    assert.equal(row.value, expected.get(row.region).cents / 100, row.region);
  }
});
