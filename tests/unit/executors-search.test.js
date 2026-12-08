import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXED_NOW, TOOL_BUDGET_MS, fastestMs } from '../helpers/setup.js';
import { getRecord, searchRecords, searchTools } from '../../src/engine/executors/search.js';
import { datasetView } from '../../src/engine/fields.js';
import { buildServer, parseCreateInput } from '../../src/store/server-model.js';
import { ctxFor, freshPresetServer, presetServer, rowsOf } from '../helpers/servers.js';

const staff = ctxFor('staff');
const glowPreset = await presetServer('glow');
const glow = () => glowPreset;
const skyroutePreset = await presetServer('skyroute');
const sky = () => skyroutePreset;

test('filters by category and counts every match', async () => {
  const customers = sky().datasets.get('customers');
  const expected = (await rowsOf(customers)).filter((r) => r.loyalty_tier === 'Gold').length;
  const result = await searchRecords(
    customers,
    { filters: { loyalty_tier: 'gold' }, limit: 5 },
    staff,
  );
  assert.equal(result.rowsMatched, expected);
  assert.equal(result.data.length, 5);
  assert.ok(result.data.every((r) => r.loyalty_tier === 'Gold'));
  assert.equal(result.sources[0].dataset, 'customers');
  assert.equal(result.sources[0].as_of, customers.profile.asOf);
  assert.equal(result.sources[0].as_of, '2026-11-13', 'latest joined_on date in the data');
});

test('masks restricted fields for staff and hides them from search text', async () => {
  const leads = glow().datasets.get('leads');
  const byEmail = await searchRecords(
    leads,
    { filters: { email: 'PRIYA@acmeretail.example' } },
    staff,
  );
  assert.equal(byEmail.rowsMatched, 1);
  assert.equal(byEmail.data[0].lead_id, 'L-0042');
  assert.equal(byEmail.data[0].email, 'pr***@acmeretail.example');
  assert.equal(byEmail.data[0].contact_name, 'P***');
  assert.deepEqual(byEmail.maskedFields.sort(), ['contact_name', 'email', 'phone']);
  const probe = await searchRecords(leads, { query: 'priya' }, staff);
  assert.equal(probe.rowsMatched, 0, 'free text never searches masked fields');
});

test('ranges on numbers and dates, sorting with a stable order', async () => {
  const bookings = sky().datasets.get('bookings');
  const result = await searchRecords(
    bookings,
    {
      filters: { fare_inr: { gte: 20000 }, booked_on: { gte: '2026-11-01', lte: '2026-12-07' } },
      sort_by: 'fare_inr',
      order: 'desc',
      limit: 50,
    },
    staff,
  );
  const expected = (await rowsOf(bookings)).filter(
    (r) => r.fare_inr >= 20000 && r.booked_on >= '2026-11-01' && r.booked_on <= '2026-12-07',
  );
  assert.equal(result.rowsMatched, expected.length);
  const fares = result.data.map((r) => r.fare_inr);
  assert.deepEqual(
    fares,
    [...fares].sort((a, b) => b - a),
  );
});

test('sorting puts empty values last in both directions and keeps file order on ties', async () => {
  const input = parseCreateInput({
    name: 'Sort check',
    goals: ['sales'],
    tables: [{ name: 'items.csv', content: ['id,v', 'a,2', 'b,', 'c,1', 'd,2', 'e,'].join('\n') }],
  });
  const server = await buildServer(input, { id: 'test-sort', owner: { uid: 'u' }, now: FIXED_NOW });
  const items = server.datasets.get('items');
  const ids = async (order) =>
    (await searchRecords(items, { sort_by: 'v', order }, staff)).data.map((r) => r.id);
  assert.deepEqual(await ids('asc'), ['c', 'a', 'd', 'b', 'e']);
  assert.deepEqual(await ids('desc'), ['a', 'd', 'c', 'b', 'e']);
});

test('rejects unknown, hidden or masked-range filters and masked sorting', async () => {
  const server = await freshPresetServer('skyroute', {
    fieldAccess: { customers: { phone: 'hidden' } },
  });
  const customers = server.datasets.get('customers');
  await assert.rejects(
    () => searchRecords(customers, { filters: { nope: 1 } }, staff),
    /cannot filter/,
  );
  await assert.rejects(
    () => searchRecords(customers, { filters: { phone: 'x' } }, staff),
    /cannot filter/,
  );
  await assert.rejects(
    () => searchRecords(customers, { filters: { email: { gte: 'a' } } }, staff),
    /exact values only/,
  );
  await assert.rejects(() => searchRecords(customers, { sort_by: 'email' }, staff), /cannot sort/);
  const result = await searchRecords(customers, { limit: 3 }, staff);
  assert.ok(
    result.data.every((r) => !('phone' in r)),
    'hidden field never returned',
  );
});

test('public callers cannot read internal datasets or see non-public fields', async () => {
  const server = sky();
  await assert.rejects(
    () => searchRecords(server.datasets.get('customers'), {}, ctxFor('public')),
    /not available at your access level/,
  );
  const flights = await searchRecords(
    server.datasets.get('flights'),
    { limit: 1 },
    ctxFor('public'),
  );
  assert.equal(flights.data.length, 1);
  const limited = await freshPresetServer('skyroute', {
    fieldAccess: { flights: { aircraft: 'internal' } },
  });
  const view = datasetView(limited.datasets.get('flights'), 'public');
  assert.ok(!view.byName.has('aircraft'));
  assert.ok(datasetView(limited.datasets.get('flights'), 'staff').byName.has('aircraft'));
});

test('get returns the record with linked data the caller can read', async () => {
  const server = sky();
  const result = await getRecord(server, server.datasets.get('customers'), 'SC-1001', staff);
  assert.equal(result.data[0].customer_id, 'SC-1001');
  assert.equal(result.data[0].email.includes('***'), true);
  const bookings = (await rowsOf(server.datasets.get('bookings'))).filter(
    (b) => b.customer_id === 'SC-1001',
  );
  assert.equal(result.related.bookings.total, bookings.length);
  assert.ok(result.related.bookings.rows.length <= 10);
  assert.ok(result.maskedFields.includes('email'));

  const booking = await getRecord(server, server.datasets.get('bookings'), 'BK-50001', staff);
  assert.equal(booking.related.customer.customer_id, booking.data[0].customer_id);
  assert.equal(booking.related.flight.flight_no, booking.data[0].flight_no);
  await assert.rejects(
    () => getRecord(server, server.datasets.get('customers'), 'SC-0000', staff),
    /No customer found/,
  );
});

test('linked internal data is not shown to public callers', async () => {
  const server = sky();
  const flight = await getRecord(server, server.datasets.get('flights'), 'SR101', ctxFor('public'));
  assert.deepEqual(flight.related, {});
  const asStaff = await getRecord(server, server.datasets.get('flights'), 'SR101', staff);
  assert.ok('bookings' in asStaff.related);
});

test('builds search and get tools with enum-constrained, strict schemas', async () => {
  const tools = searchTools(glow());
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'search_customers',
      'get_customer',
      'search_orders',
      'get_order',
      'search_products',
      'get_product',
      'search_leads',
      'get_lead',
    ],
  );
  const searchOrders = tools.find((t) => t.name === 'search_orders');
  assert.equal(searchOrders.scope, 'staff');
  assert.match(searchOrders.description, /1500 rows/);
  const schema = searchOrders.inputSchema;
  assert.ok(schema.safeParse({ filters: { channel: 'App' } }).success);
  assert.ok(!schema.safeParse({ filters: { channel: 'Fax' } }).success);
  assert.ok(!schema.safeParse({ filters: { unknown_field: 1 } }).success);
  assert.ok(!schema.safeParse({ limit: 51 }).success);
  assert.equal(schema.parse({}).limit, 20);
  const flights = searchTools(sky()).find((t) => t.name === 'search_flights');
  assert.equal(flights.scope, 'public');
});

test('search over 1,500 orders runs within the latency budget', async () => {
  const orders = glow().datasets.get('orders');
  const args = { query: 'pune', sort_by: 'amount_inr', order: 'desc' };
  assert.ok((await fastestMs(() => searchRecords(orders, args, staff))) < TOOL_BUDGET_MS);
});
