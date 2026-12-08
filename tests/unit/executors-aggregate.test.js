import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_BUDGET_MS, fastestMs } from '../helpers/setup.js';
import {
  aggregateRecords,
  aggregateTools,
  metricValue,
} from '../../src/engine/executors/aggregate.js';
import { ctxFor, presetServer, rowsOf } from '../helpers/servers.js';

const staff = ctxFor('staff');
const glowPreset = await presetServer('glow');
const orders = () => glowPreset.datasets.get('orders');
const sum = (rows, field) => Math.round(rows.reduce((a, r) => a + r[field], 0) * 100) / 100;

test('sum of revenue by channel matches a manual computation', async () => {
  const result = await aggregateRecords(
    orders(),
    { metric: 'sum', field: 'amount_inr', group_by: 'channel' },
    staff,
  );
  const rows = await rowsOf(orders());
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

test('monthly order counts within a date range', async () => {
  const result = await aggregateRecords(
    orders(),
    { metric: 'count', period: 'month', from: '2026-09-01', to: '2026-11-30' },
    staff,
  );
  assert.deepEqual(
    result.data.map((g) => g.period),
    ['2026-09', '2026-10', '2026-11'],
  );
  const expected = (await rowsOf(orders())).filter(
    (r) => r.order_date >= '2026-11-01' && r.order_date <= '2026-11-30',
  ).length;
  assert.equal(result.data[2].value, expected);
});

test('average fare by cabin with filters, and min/max', async () => {
  const bookings = (await presetServer('skyroute')).datasets.get('bookings');
  const result = await aggregateRecords(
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
  const business = (await rowsOf(bookings)).filter(
    (r) => r.cabin === 'Business' && r.status === 'Completed',
  );
  const avg =
    Math.round((business.reduce((a, r) => a + r.fare_inr, 0) / business.length) * 100) / 100;
  assert.equal(result.data.find((g) => g.cabin === 'Business').value, avg);
  const max = await aggregateRecords(bookings, { metric: 'max', field: 'fare_inr' }, staff);
  assert.equal(max.data[0].value, Math.max(...(await rowsOf(bookings)).map((r) => r.fare_inr)));
});

test('groups beyond the limit are summarised, not silently dropped', async () => {
  const result = await aggregateRecords(
    orders(),
    { metric: 'sum', field: 'amount_inr', group_by: 'customer_id', limit: 5 },
    staff,
  );
  assert.equal(result.data.length, 5);
  assert.ok(result.rowsMatched > 5);
  assert.match(result.summary, /showing 5 of \d+ groups/);
});

test('rejects invalid metric fields, masked groups and missing dates', async () => {
  await assert.rejects(
    () => aggregateRecords(orders(), { metric: 'sum', field: 'channel' }, staff),
    /needs a numeric field/,
  );
  await assert.rejects(() => aggregateRecords(orders(), { metric: 'sum' }, staff), /numeric field/);
  const customers = (await presetServer('glow')).datasets.get('customers');
  await assert.rejects(
    () => aggregateRecords(customers, { group_by: 'email' }, staff),
    /cannot group by "email"/,
  );
  const products = (await presetServer('glow')).datasets.get('products');
  await assert.rejects(
    () => aggregateRecords(products, { period: 'month' }, staff),
    /needs a date/,
  );
});

test('weekly buckets start on Monday; metric values round sums and averages', async () => {
  const result = await aggregateRecords(orders(), { period: 'week', limit: 50 }, staff);
  assert.ok(result.data.length > 1);
  assert.ok(result.data.every((d) => new Date(`${d.period}T00:00:00Z`).getUTCDay() === 1));
  const empty = { n: 0, s: null, a: null, lo: null, hi: null };
  assert.equal(metricValue('avg', empty), null);
  assert.equal(metricValue('count', { ...empty, n: 4 }), 4);
  assert.equal(metricValue('min', { n: 3, s: 6, a: 2, lo: 1, hi: 3 }), 1);
  assert.equal(metricValue('sum', { n: 2, s: 1.234, a: 0.617, lo: 0.5, hi: 0.734 }), 1.23);
});

test('builds aggregate tools only where there is something to aggregate', async () => {
  const tools = aggregateTools(await presetServer('glow'));
  assert.deepEqual(
    tools.map((t) => t.name),
    ['aggregate_orders', 'aggregate_products'],
  );
  const tool = tools.find((t) => t.name === 'aggregate_orders');
  assert.ok(tool.inputSchema.safeParse({ metric: 'sum', field: 'amount_inr' }).success);
  assert.ok(!tool.inputSchema.safeParse({ metric: 'median' }).success);
  assert.ok(!tool.inputSchema.safeParse({ field: 'email' }).success);
  assert.match(tool.reason, /computed exactly by code/);
});

test('aggregation over 1,500 orders runs within the latency budget', async () => {
  const args = { metric: 'sum', field: 'amount_inr', group_by: 'city', period: 'month' };
  assert.ok((await fastestMs(() => aggregateRecords(orders(), args, staff))) < TOOL_BUDGET_MS);
});
