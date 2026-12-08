import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { namesMatch, singular } from '../../src/engine/relations.js';
import { quoteIdent } from '../../src/engine/sql.js';
import { detectRelationsSql } from '../../src/engine/tables.js';

const engine = createDataEngine();
after(() => engine.close());

const ds = (name, primaryKey, columns, rows) => ({
  name,
  profile: { primaryKey, columns: columns.map((c) => ({ name: c, type: 'text' })) },
  rows,
});

let serial = 0;
/** Loads the datasets as text tables and detects relations in SQL. */
function detectRelations(datasets, options) {
  serial += 1;
  return engine.use(`rel-${serial}`, async (db) => {
    for (const d of datasets) {
      const columns = d.profile.columns.map((c) => quoteIdent(c.name));
      await db.run(
        `CREATE TABLE ${db.table(d.name)} (__row BIGINT, ${columns.map((c) => `${c} VARCHAR`).join(', ')})`,
      );
      for (const [i, row] of d.rows.entries()) {
        await db.run(
          `INSERT INTO ${db.table(d.name)} VALUES (?, ${columns.map(() => '?').join(', ')})`,
          [i, ...d.profile.columns.map((c) => row[c.name] ?? null)],
        );
      }
    }
    return detectRelationsSql(db, datasets, options);
  });
}

const customers = ds(
  'customers',
  'customer_id',
  ['customer_id', 'name'],
  [
    { customer_id: 'C-1', name: 'A' },
    { customer_id: 'C-2', name: 'B' },
  ],
);
const flights = ds('flights', 'flight_no', ['flight_no'], [{ flight_no: 'SR101' }]);

test('singular handles common plural forms', () => {
  assert.equal(singular('customers'), 'customer');
  assert.equal(singular('categories'), 'category');
  assert.equal(singular('boxes'), 'box');
  assert.equal(singular('status'), 'statu');
  assert.equal(singular('address'), 'address');
  assert.equal(singular('stock'), 'stock');
});

test('namesMatch accepts the key name and <singular>_id forms', () => {
  assert.ok(namesMatch('customer_id', { name: 'customers', primaryKey: 'customer_id' }));
  assert.ok(namesMatch('customer_id', { name: 'customers', primaryKey: 'id' }));
  assert.ok(namesMatch('flight_no', { name: 'flights', primaryKey: 'flight_no' }));
  assert.ok(namesMatch('product_sku', { name: 'products', primaryKey: 'sku_id' }));
  assert.ok(!namesMatch('owner', { name: 'customers', primaryKey: 'customer_id' }));
});

test('finds a foreign key when names match and ≥ 80% of values exist', async () => {
  const orders = ds(
    'orders',
    'order_id',
    ['order_id', 'customer_id', 'flight_no'],
    [
      { order_id: 'O-1', customer_id: 'C-1', flight_no: 'SR101' },
      { order_id: 'O-2', customer_id: 'C-2', flight_no: 'SR101' },
      { order_id: 'O-3', customer_id: 'C-1', flight_no: '' },
      { order_id: 'O-4', customer_id: 'C-2', flight_no: null },
      { order_id: 'O-5', customer_id: 'C-9', flight_no: 'SR101' },
    ],
  );
  const relations = await detectRelations([customers, orders, flights]);
  assert.deepEqual(relations, [
    {
      from: { dataset: 'orders', column: 'customer_id' },
      to: { dataset: 'customers', column: 'customer_id' },
      overlap: 0.8,
    },
    {
      from: { dataset: 'orders', column: 'flight_no' },
      to: { dataset: 'flights', column: 'flight_no' },
      overlap: 1,
    },
  ]);
});

test('ignores low overlap, unmatched names and tables without keys', async () => {
  const orders = ds(
    'orders',
    null,
    ['customer_id', 'city'],
    [
      { customer_id: 'X-1', city: 'Pune' },
      { customer_id: 'C-1', city: 'Pune' },
    ],
  );
  assert.deepEqual(await detectRelations([customers, orders]), []);
  assert.deepEqual((await detectRelations([customers, orders], { minOverlap: 0.5 })).length, 1);
});
