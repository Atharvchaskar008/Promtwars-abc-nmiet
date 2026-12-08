import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  customerOverview,
  customerSegments,
  customerStatsSql,
  customerTools,
  findCustomerModel,
  inactiveCustomers,
} from '../../src/engine/executors/customers.js';
import { useTable } from '../../src/engine/table-handle.js';
import { ctxFor, freshPresetServer, presetServer, rowsOf } from '../helpers/servers.js';

const staff = ctxFor('staff');
const glowPreset = await presetServer('glow');
const model = () => findCustomerModel(glowPreset);
const DAY = 86_400_000;
const buyers = async (m) =>
  new Set((await rowsOf(m.transactions)).filter((r) => r.order_date).map((r) => r.customer_id));

/** The segment rules, as documented for owners. */
function segmentFor({ r, f, m }) {
  if (r >= 4 && f >= 4 && m >= 4) return 'Champions';
  if (f >= 4 && r >= 3) return 'Loyal';
  if (r >= 4 && f <= 2) return 'New';
  if (r <= 2 && (f >= 3 || m >= 3)) return 'At risk';
  if (r <= 2) return 'Hibernating';
  return 'Needs attention';
}

test('finds customers and their transactions with date and amount fields', async () => {
  const m = model();
  assert.equal(m.customers.name, 'customers');
  assert.equal(m.transactions.name, 'orders');
  assert.equal(m.link, 'customer_id');
  assert.equal(m.date, 'order_date');
  assert.equal(m.amount, 'amount_inr');
  assert.equal(findCustomerModel(await presetServer('skyroute')).transactions.name, 'bookings');
  assert.equal(findCustomerModel(await presetServer('exchange')), null);
});

test('customer overview totals match a manual computation', async () => {
  const m = model();
  const id = (await rowsOf(m.transactions))[0].customer_id;
  const mine = (await rowsOf(m.transactions)).filter((r) => r.customer_id === id);
  const total = Math.round(mine.reduce((a, r) => a + r.amount_inr, 0) * 100) / 100;
  const result = await customerOverview(m, id, staff);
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
  await assert.rejects(() => customerOverview(m, 'GC-9999', staff), /No customer found/);
});

test('a customer without purchases is reported, not an error', async () => {
  const m = model();
  const active = await buyers(m);
  const quiet = (await rowsOf(m.customers)).find((c) => !active.has(c.customer_id));
  if (!quiet) return;
  const result = await customerOverview(m, quiet.customer_id, staff);
  assert.equal(result.data[0].segment, 'No purchases yet');
});

test('inactive customers: correct cut-off, most valuable first', async () => {
  const m = model();
  const result = await inactiveCustomers(m, { days: 60, limit: 50 }, staff);
  const reference = Date.parse(`${m.transactions.profile.asOf}T00:00:00Z`);
  const expected = new Set();
  for (const row of await rowsOf(m.transactions)) {
    expected.add(row.customer_id);
  }
  const lastByCustomer = new Map();
  for (const row of await rowsOf(m.transactions)) {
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

test('segments cover every customer with purchases', async () => {
  const result = await customerSegments(model(), staff);
  const total = result.data.reduce((a, s) => a + s.customers, 0);
  assert.equal(total, (await buyers(model())).size);
  assert.ok(result.data.every((s) => s.examples.length > 0 && s.examples.length <= 5));
  assert.ok(result.data.some((s) => s.segment === 'Champions'));
});

test('every customer gets the segment its 1-5 scores call for', async () => {
  const m = model();
  const rows = await useTable(m.transactions, (db) =>
    db.all(`SELECT * FROM ${customerStatsSql(db, m)}`, [m.transactions.profile.asOf]),
  );
  assert.equal(rows.length, (await buyers(m)).size);
  for (const row of rows) {
    assert.ok([row.r, row.f, row.m].every((score) => score >= 1 && score <= 5));
    assert.equal(row.segment, segmentFor(row), row.id);
  }
  assert.ok(new Set(rows.map((r) => r.segment)).size >= 3);
  const step = Math.ceil(rows.length / 30);
  for (const row of rows.filter((_, i) => i % step === 0)) {
    const overview = await customerOverview(m, row.id, staff);
    assert.equal(overview.data[0].segment, row.segment, row.id);
    assert.equal(overview.data[0].days_since_last, row.recency, row.id);
  }
});

test('tools exist only when the goals call for them, always at staff scope', async () => {
  const tools = customerTools(await presetServer('glow'));
  assert.deepEqual(
    tools.map((t) => t.name),
    ['customer_overview', 'inactive_customers', 'customer_segments'],
  );
  assert.ok(tools.every((t) => t.scope === 'staff' && t.goalMatch));
  assert.match(tools[0].reason, /goals include sales, marketing, customers/);
  const opsOnly = await freshPresetServer('glow');
  opsOnly.goals = ['operations'];
  assert.deepEqual(customerTools(opsOnly), []);
  assert.ok(!tools[1].inputSchema.safeParse({ days: 3 }).success);
});

test('public callers cannot use customer insights', async () => {
  await assert.rejects(() => customerSegments(model(), ctxFor('public')), /not available/);
});
