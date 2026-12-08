import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDataEngine } from '../../src/engine/duckdb.js';
import {
  coerceSql,
  filterSql,
  quoteIdent,
  readSql,
  storageType,
  textSearchSql,
  textSql,
  whereClause,
} from '../../src/engine/sql.js';
import { coerceValue } from '../../src/engine/types.js';

const engine = createDataEngine();
after(() => engine.close());

test('quotes identifiers and refuses empty or NUL names', () => {
  assert.equal(quoteIdent('order_id'), '"order_id"');
  assert.equal(quoteIdent('a"b'), '"a""b"');
  assert.throws(() => quoteIdent(''), /Invalid SQL identifier/);
  assert.throws(() => quoteIdent('a\u0000'), /Invalid SQL identifier/);
  assert.throws(() => quoteIdent(7), /Invalid SQL identifier/);
});

test('maps profiled types to storage types', () => {
  assert.deepEqual(
    ['integer', 'currency', 'date', 'datetime', 'boolean', 'email', 'id', 'text'].map(storageType),
    ['DOUBLE', 'DOUBLE', 'DATE', 'TIMESTAMPTZ', 'BOOLEAN', 'VARCHAR', 'VARCHAR', 'VARCHAR'],
  );
});

const CASES = {
  number: [
    '42',
    '-7.5',
    '1,250',
    '12,34,567.50',
    '₹ 1,200',
    'Rs. 99',
    '450 INR',
    'abc',
    '',
    '  ',
    '1,2',
  ],
  date: ['2026-01-05', '5/1/2026', '05-01-2026', '31/02/2026', '2026-13-01', 'soon', ''],
  datetime: ['2026-01-05T10:30:00Z', '2026-01-05 10:30', '2026-01-05T10:30:00+05:30', 'nope'],
  boolean: ['yes', 'No', 'TRUE', 'n', 'maybe', ''],
  email: [' Asha@Example.IN ', ''],
  text: ['  hello ', ''],
};

test('SQL coercion and read-back match coerceValue for every type', async () => {
  const mismatches = [];
  await engine.use('coerce', async (db) => {
    for (const [type, values] of Object.entries(CASES)) {
      for (const value of values) {
        const sql = `SELECT ${readSql(type, `CAST(${coerceSql(type, 'v')} AS ${storageType(type)})`)} AS out FROM (SELECT ?::VARCHAR AS v)`;
        const [{ out }] = await db.all(sql, [value]);
        const expected = coerceValue(type, value);
        if (out !== expected) mismatches.push({ type, value, out, expected });
      }
    }
  });
  assert.deepEqual(mismatches, []);
});

test('text form of stored values equals String() of the typed value', async () => {
  const rows = await engine.use('text', (db) =>
    db.all(
      `SELECT ${textSql('integer', 'n')} AS whole, ${textSql('number', 'f')} AS frac, ${textSql('boolean', 'b')} AS flag, ${textSql('date', 'd')} AS day, ${textSql('id', 's')} AS id FROM (SELECT 1042.0::DOUBLE AS n, 2.5::DOUBLE AS f, true AS b, DATE '2026-03-04' AS d, 'C-9' AS s)`,
    ),
  );
  assert.deepEqual(rows[0], {
    whole: '1042',
    frac: '2.5',
    flag: 'true',
    day: '2026-03-04',
    id: 'C-9',
  });
});

const view = {
  byName: new Map(
    [
      { name: 'status', type: 'category' },
      { name: 'amount', type: 'currency' },
      { name: 'placed_on', type: 'date' },
      { name: 'vip', type: 'boolean' },
    ].map((c) => [c.name, c]),
  ),
};

test('filters bind every value: ranges, exact text and nulls', () => {
  const { sql, params } = filterSql(
    {
      status: ' Paid ',
      amount: { gte: 100, lte: 500 },
      placed_on: { gte: '2026-01-01T00:00:00Z' },
      vip: true,
      skipped: undefined,
    },
    view,
  );
  assert.deepEqual(params, [' Paid ', 100, 500, '2026-01-01', true]);
  assert.equal(sql.length, 5);
  assert.match(sql[0], /lower\(trim\("status"\)\) = lower\(trim\(\?\)\)/);
  assert.match(sql[3], /strftime\("placed_on", '%Y-%m-%d'\) >= \?/);
  assert.deepEqual(filterSql({ amount: null, placed_on: {} }, view).sql, [
    '"amount" IS NULL',
    '"placed_on" IS NOT NULL',
  ]);
  assert.deepEqual(filterSql({ placed_on: '2026-02-03 extra' }, view).params, ['2026-02-03']);
  assert.deepEqual(filterSql(undefined, view), { sql: [], params: [] });
  assert.throws(() => filterSql({ nope: 1 }, view), /Unknown filter field/);
  assert.equal(whereClause([]), '');
  assert.equal(whereClause(['a', 'b']), ' WHERE a AND b');
});

test('text search matches any text column, ignoring case', async () => {
  assert.equal(textSearchSql('  ', [{ name: 'a' }]), null);
  assert.deepEqual(textSearchSql('x', []), { sql: 'FALSE', params: [] });
  const search = textSearchSql(' PUNE ', [{ name: 'city' }, { name: 'note' }]);
  assert.deepEqual(search.params, ['pune', 'pune']);
  const rows = await engine.use('search', (db) =>
    db.all(
      `SELECT id FROM (VALUES (1, 'Pune', NULL), (2, 'Delhi', 'ships to pune'), (3, 'Goa', NULL)) t(id, city, note)${whereClause([search.sql])} ORDER BY id`,
      search.params,
    ),
  );
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
});
