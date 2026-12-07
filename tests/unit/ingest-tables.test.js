import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../../src/config.js';
import { detectDelimiter, parseCsv } from '../../src/ingest/csv.js';
import { parseJsonTable } from '../../src/ingest/json.js';
import { ingestTables } from '../../src/ingest/index.js';
import { datasetName, toSnakeCase } from '../../src/ingest/names.js';

const small = { ...LIMITS, maxRows: 3, maxColumns: 3, maxTableBytes: 200 };

test('parses a comma CSV with BOM, quotes and snake_case headers', () => {
  const bom = String.fromCharCode(0xfeff);
  const csv = `${bom}Customer ID,Full Name,"Amount (INR)"\nC-1,"Asha, K",1200\nC-2,Ravi,900\n`;
  const { columns, rows } = parseCsv(csv, LIMITS);
  assert.deepEqual(columns, ['customer_id', 'full_name', 'amount_inr']);
  assert.deepEqual(rows[0], { customer_id: 'C-1', full_name: 'Asha, K', amount_inr: '1200' });
  assert.equal(rows.length, 2);
});

test('detects semicolon and tab delimiters', () => {
  assert.equal(detectDelimiter('a;b;c'), ';');
  assert.equal(detectDelimiter('a\tb\tc'), '\t');
  assert.equal(detectDelimiter('"a;b",c,d'), ',');
  const { rows } = parseCsv('id;city\n1;Pune\n', LIMITS);
  assert.deepEqual(rows, [{ id: '1', city: 'Pune' }]);
});

test('accepts a header-only CSV (start empty)', () => {
  const { columns, rows } = parseCsv('lead_id,company,status\n', LIMITS);
  assert.deepEqual(columns, ['lead_id', 'company', 'status']);
  assert.equal(rows.length, 0);
});

test('rejects empty, binary, oversized and malformed CSV with clear messages', () => {
  assert.throws(() => parseCsv('   ', LIMITS), /empty/);
  assert.throws(() => parseCsv('a,b\n1,\u00002', LIMITS), /binary/);
  assert.throws(() => parseCsv('a\n' + 'x'.repeat(300), small), { status: 413 });
  assert.throws(() => parseCsv('a,b\n1,2,3\n', LIMITS), /different number of columns/);
  assert.throws(() => parseCsv('a,"b\n1,2\n', LIMITS), /Invalid CSV/);
});

test('rejects duplicate or empty headers', () => {
  assert.throws(() => parseCsv('Name,name\n1,2\n', LIMITS), /duplicate column "name"/);
  assert.throws(() => parseCsv('a,,c\n1,2,3\n', LIMITS), /column 2 has no usable name/);
});

test('enforces row and column limits at the boundary', () => {
  assert.equal(parseCsv('a\n1\n2\n3\n', small).rows.length, 3);
  assert.throws(() => parseCsv('a\n1\n2\n3\n4\n', small), /Too many rows \(4\)/);
  assert.throws(() => parseCsv('a,b,c,d\n1,2,3,4\n', small), /Too many columns/);
});

test('parses JSON arrays, stringifying nested values and filling gaps', () => {
  const json = JSON.stringify([
    { orderId: 'O-1', amount: 120.5, tags: ['a'], meta: { x: 1 } },
    { orderId: 'O-2', paid: true, amount: null },
  ]);
  const { columns, rows } = parseJsonTable(json, LIMITS);
  assert.deepEqual(columns, ['order_id', 'amount', 'tags', 'meta', 'paid']);
  assert.deepEqual(rows[0], {
    order_id: 'O-1',
    amount: '120.5',
    tags: '["a"]',
    meta: '{"x":1}',
    paid: '',
  });
  assert.deepEqual(rows[1], { order_id: 'O-2', amount: '', tags: '', meta: '', paid: 'true' });
});

test('rejects invalid JSON shapes', () => {
  assert.throws(() => parseJsonTable('{oops', LIMITS), /Invalid JSON/);
  assert.throws(() => parseJsonTable('{"a":1}', LIMITS), /array of objects/);
  assert.throws(() => parseJsonTable('[1,2]', LIMITS), /must be an object/);
  assert.throws(() => parseJsonTable('[{}]', LIMITS), /no fields/);
  assert.throws(() => parseJsonTable('[{"A":1,"a":2}]', LIMITS), /duplicate column/);
});

test('names: snake_case, digits prefixed, dataset names sanitised', () => {
  assert.equal(toSnakeCase('Order Date (IST)'), 'order_date_ist');
  assert.equal(toSnakeCase('customerID'), 'customer_id');
  assert.equal(toSnakeCase('2024 Sales'), 'col_2024_sales');
  assert.equal(toSnakeCase('!!!'), '');
  assert.equal(datasetName('Daily Prices.csv'), 'daily_prices');
  assert.equal(datasetName('2025 orders'), 'col_2025_orders');
  assert.equal(datasetName('***'), '');
});

test('ingestTables names the failing table and rejects duplicates or too many tables', () => {
  const ok = ingestTables([{ name: 'Orders.csv', format: 'csv', content: 'id\n1\n' }], LIMITS);
  assert.equal(ok[0].name, 'orders');
  assert.throws(
    () => ingestTables([{ name: 'bad', format: 'json', content: '{' }], LIMITS),
    /Table "bad": Invalid JSON/,
  );
  assert.throws(
    () =>
      ingestTables(
        [
          { name: 'a', format: 'csv', content: 'x\n1' },
          { name: 'A', format: 'csv', content: 'x\n1' },
        ],
        LIMITS,
      ),
    /both named "a"/,
  );
  assert.throws(() => ingestTables([{ name: '***', format: 'csv', content: 'x\n1' }], LIMITS));
  const six = Array.from({ length: 6 }, (_, i) => ({ name: `t${i}`, format: 'csv', content: 'x' }));
  assert.throws(() => ingestTables(six, LIMITS), /Too many tables/);
});
