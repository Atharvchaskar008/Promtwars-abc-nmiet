import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateRecords,
  aggregateTools,
  applyMetric,
  periodKey,
} from '../../src/engine/executors/aggregate.js';
import { ctxFor, presetServer } from '../helpers/servers.js';

const staff = ctxFor('staff');
const orders = () => presetServer('glow').datasets.get('orders');
const sum = (rows, field) => Math.round(rows.reduce((a, r) => a + r[field], 0) * 100) / 100;

test('sum of revenue by channel matches a manual computation', () => {
  const result = aggregateRecords(
    orders(),
    { metric: 'sum', field: 'amount_inr', group_by: 'channel' },
    staff,
  );
  const rows = orders().rows;
  for (const group of result.data) {
    assert.equal(
      group.value,
      sum(
        rows.filter((r) => r.channel === group.channel),
        'amount_inr',
      ),
    );
  }
  const values = result.data.map((g) => g.value);
  assert.deepEqual(
    values,
    [...values].sort((a, b) => b - a),
  );
  assert.match(result.summary, /overall \d+/);
});

test('monthly order counts within a date range', () => {
  const result = aggregateRecords(
    orders(),
    { metric: 'count', period: 'month', from: '2026-09-01', to: '2026-11-30' },
    staff,
  );
  assert.deepEqual(
    result.data.map((g) => g.period),
    ['2026-09', '2026-10', '2026-11'],
  );
  const expected = orders().rows.filter(
    (r) => r.order_date >= '2026-11-01' && r.order_date <= '2026-11-30',
  ).length;
  assert.equal(result.data[2].value, expected);
});

test('average fare by cabin with filters, and min/max', () => {
  const bookings = presetServer('skyroute').datasets.get('bookings');
  const result = aggregateRecords(
    bookings,
    {
      metric: 'avg',
      field: 'fare_inr',
      group_by: 'cabin',
      filters: { status: 'Completed' },
      order: 'asc',
    },
    staff,
  );
  assert.equal(result.data[0].cabin, 'Economy');
  const business = bookings.rows.filter((r) => r.cabin === 'Business' && r.status === 'Completed');
  const avg =
    Math.round((business.reduce((a, r) => a + r.fare_inr, 0) / business.length) * 100) / 100;
  assert.equal(result.data.find((g) => g.cabin === 'Business').value, avg);
  const max = aggregateRecords(bookings, { metric: 'max', field: 'fare_inr' }, staff);
  assert.equal(max.data[0].value, Math.max(...bookings.rows.map((r) => r.fare_inr)));
});

test('groups beyond the limit are summarised, not silently dropped', () => {
  const result = aggregateRecords(
    orders(),
    { metric: 'sum', field: 'amount_inr', group_by: 'customer_id', limit: 5 },
    staff,
  );
  assert.equal(result.data.length, 5);
  assert.ok(result.rowsMatched > 5);
  assert.match(result.summary, /showing 5 of \d+ groups/);
});

test('rejects invalid metric fields, masked groups and missing dates', () => {
  assert.throws(
    () => aggregateRecords(orders(), { metric: 'sum', field: 'channel' }, staff),
    /needs a numeric field/,
  );
  assert.throws(() => aggregateRecords(orders(), { metric: 'sum' }, staff), /numeric field/);
  const customers = presetServer('glow').datasets.get('customers');
  assert.throws(
    () => aggregateRecords(customers, { group_by: 'email' }, staff),
    /cannot group by "email"/,
  );
  const products = presetServer('glow').datasets.get('products');
  assert.throws(() => aggregateRecords(products, { period: 'month' }, staff), /needs a date/);
});

test('period keys and metric helpers', () => {
  assert.equal(periodKey('2026-12-07', 'month'), '2026-12');
  assert.equal(periodKey('2026-12-09T10:00:00.000Z', 'week'), '2026-12-07');
  assert.equal(periodKey('2026-12-06', 'week'), '2026-11-30');
  assert.equal(periodKey('2026-12-06', 'day'), '2026-12-06');
  assert.equal(applyMetric('avg', [], 0), null);
  assert.equal(applyMetric('min', [3, 1, 2], 3), 1);
  assert.equal(applyMetric('count', [], 4), 4);
});

test('builds aggregate tools only where there is something to aggregate', () => {
  const tools = aggregateTools(presetServer('glow'));
  assert.deepEqual(
    tools.map((t) => t.name),
    ['aggregate_customers', 'aggregate_orders', 'aggregate_products', 'aggregate_leads'],
  );
  const tool = tools.find((t) => t.name === 'aggregate_orders');
  assert.ok(tool.inputSchema.safeParse({ metric: 'sum', field: 'amount_inr' }).success);
  assert.ok(!tool.inputSchema.safeParse({ metric: 'median' }).success);
  assert.ok(!tool.inputSchema.safeParse({ field: 'email' }).success);
  assert.match(tool.reason, /computed exactly by code/);
});

test('aggregation over 1,500 orders runs under 50 ms', () => {
  const started = performance.now();
  aggregateRecords(
    orders(),
    { metric: 'sum', field: 'amount_inr', group_by: 'city', period: 'month' },
    staff,
  );
  assert.ok(performance.now() - started < 50);
});
