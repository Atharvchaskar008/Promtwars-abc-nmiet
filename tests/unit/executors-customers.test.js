import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  customerOverview,
  customerSegments,
  customerStats,
  customerTools,
  findCustomerModel,
  inactiveCustomers,
  segmentFor,
} from '../../src/engine/executors/customers.js';
import { ctxFor, freshPresetServer, presetServer } from '../helpers/servers.js';

const staff = ctxFor('staff');
const model = () => findCustomerModel(presetServer('glow'));
const DAY = 86_400_000;

test('finds customers and their transactions with date and amount fields', () => {
  const m = model();
  assert.equal(m.customers.name, 'customers');
  assert.equal(m.transactions.name, 'orders');
  assert.equal(m.link, 'customer_id');
  assert.equal(m.date, 'order_date');
  assert.equal(m.amount, 'amount_inr');
  assert.equal(findCustomerModel(presetServer('skyroute')).transactions.name, 'bookings');
  assert.equal(findCustomerModel(presetServer('exchange')), null);
});

test('customer overview totals match a manual computation', () => {
  const m = model();
  const id = m.transactions.rows[0].customer_id;
  const mine = m.transactions.rows.filter((r) => r.customer_id === id);
  const total = Math.round(mine.reduce((a, r) => a + r.amount_inr, 0) * 100) / 100;
  const result = customerOverview(m, id, staff);
  const [row] = result.data;
  assert.equal(row.order_count, mine.length);
  assert.equal(row.total_spend, total);
  assert.equal(
    row.last_order,
    mine
      .map((r) => r.order_date)
      .sort()
      .at(-1),
  );
  assert.ok(row.email.includes('***'), 'personal fields are masked');
  assert.ok(result.related.recent_orders.length <= 5);
  assert.throws(() => customerOverview(m, 'GC-9999', staff), /No customer found/);
});

test('a customer without purchases is reported, not an error', () => {
  const m = model();
  const stats = customerStats(m);
  const quiet = m.customers.rows.find((c) => !stats.byCustomer.has(c.customer_id));
  if (!quiet) return;
  const result = customerOverview(m, quiet.customer_id, staff);
  assert.equal(result.data[0].segment, 'No purchases yet');
});

test('inactive customers: correct cut-off, most valuable first', () => {
  const m = model();
  const result = inactiveCustomers(m, { days: 60, limit: 50 }, staff);
  const reference = Date.parse(`${m.transactions.profile.asOf}T00:00:00Z`);
  const expected = new Set();
  for (const row of m.transactions.rows) {
    expected.add(row.customer_id);
  }
  const lastByCustomer = new Map();
  for (const row of m.transactions.rows) {
    const prev = lastByCustomer.get(row.customer_id);
    if (!prev || row.order_date > prev) lastByCustomer.set(row.customer_id, row.order_date);
  }
  const lapsed = [...lastByCustomer.entries()].filter(
    ([, last]) => (reference - Date.parse(`${last}T00:00:00Z`)) / DAY >= 60,
  );
  assert.equal(result.rowsMatched, lapsed.length);
  assert.ok(result.rowsMatched > 0);
  const spends = result.data.map((d) => d.total_spend);
  assert.deepEqual(
    spends,
    [...spends].sort((a, b) => b - a),
  );
  assert.ok(result.data.every((d) => d.days_since_last >= 60));
  assert.ok(result.data[0].full_name.endsWith('***'));
});

test('segments cover every customer with purchases', () => {
  const result = customerSegments(model(), staff);
  const total = result.data.reduce((a, s) => a + s.customers, 0);
  assert.equal(total, customerStats(model()).byCustomer.size);
  assert.ok(result.data.every((s) => s.examples.length > 0 && s.examples.length <= 5));
  assert.ok(result.data.some((s) => s.segment === 'Champions'));
});

test('segment rules', () => {
  assert.equal(segmentFor({ r: 5, f: 5, m: 5 }), 'Champions');
  assert.equal(segmentFor({ r: 3, f: 4, m: 2 }), 'Loyal');
  assert.equal(segmentFor({ r: 5, f: 1, m: 1 }), 'New');
  assert.equal(segmentFor({ r: 1, f: 4, m: 2 }), 'At risk');
  assert.equal(segmentFor({ r: 2, f: 1, m: 1 }), 'Hibernating');
  assert.equal(segmentFor({ r: 3, f: 2, m: 2 }), 'Needs attention');
});

test('tools exist only when the goals call for them, always at staff scope', () => {
  const tools = customerTools(presetServer('glow'));
  assert.deepEqual(
    tools.map((t) => t.name),
    ['customer_overview', 'inactive_customers', 'customer_segments'],
  );
  assert.ok(tools.every((t) => t.scope === 'staff' && t.goalMatch));
  assert.match(tools[0].reason, /goals include sales, marketing, customers/);
  const opsOnly = freshPresetServer('glow');
  opsOnly.goals = ['operations'];
  assert.deepEqual(customerTools(opsOnly), []);
  assert.ok(!tools[1].inputSchema.safeParse({ days: 3 }).success);
});

test('public callers cannot use customer insights', () => {
  assert.throws(() => customerSegments(model(), ctxFor('public')), /not available/);
});
