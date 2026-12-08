import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  linkedFields,
  overdueItems,
  statusBreakdown,
  statusTools,
} from '../../src/engine/executors/status.js';
import { ctxFor, freshPresetServer, presetServer, rowsOf } from '../helpers/servers.js';

const skyroutePreset = await presetServer('skyroute');
const sky = () => skyroutePreset;
const complaints = () => sky().datasets.get('complaints');
const staff = { ...ctxFor('staff'), today: '2026-12-07' };

test('breakdown counts every complaint once, by status', async () => {
  const result = await statusBreakdown(sky(), complaints(), {}, staff);
  const total = result.data.reduce((a, d) => a + d.count, 0);
  assert.equal(total, (await rowsOf(complaints())).length);
  const open = (await rowsOf(complaints())).filter((r) =>
    ['Open', 'In progress'].includes(r.status),
  );
  const openCount = result.data.filter((d) => d.state === 'open').reduce((a, d) => a + d.count, 0);
  assert.equal(openCount, open.length);
  const pastDue = open.filter((r) => r.due_by < '2026-12-07').length;
  assert.match(result.summary, new RegExp(`${pastDue} open past due as of 2026-12-07`));
});

test('breakdown supports group_by, filters and linked filters', async () => {
  const grouped = await statusBreakdown(sky(), complaints(), { group_by: 'category' }, staff);
  assert.ok(grouped.data.every((d) => typeof d.category === 'string'));
  const gold = await statusBreakdown(
    sky(),
    complaints(),
    { filters: { priority: 'High' }, linked: { 'customers.loyalty_tier': 'Gold' } },
    staff,
  );
  const goldIds = new Set(
    (await rowsOf(sky().datasets.get('customers')))
      .filter((c) => c.loyalty_tier === 'Gold')
      .map((c) => c.customer_id),
  );
  const expected = (await rowsOf(complaints())).filter(
    (r) => r.priority === 'High' && goldIds.has(r.customer_id),
  ).length;
  assert.equal(gold.rowsMatched, expected);
  await assert.rejects(
    () => statusBreakdown(sky(), complaints(), { group_by: 'notes_x' }, staff),
    /cannot group/,
  );
});

test('overdue: C-104 appears for Gold customers open more than 3 days', async () => {
  const result = await overdueItems(
    sky(),
    complaints(),
    { older_than_days: 3, linked: { 'customers.loyalty_tier': 'Gold' }, limit: 50 },
    staff,
  );
  const c104 = result.data.find((r) => r.complaint_id === 'C-104');
  assert.ok(c104, 'C-104 is listed');
  assert.equal(c104.age_days, 6);
  assert.equal(c104.days_overdue, 4);
  assert.ok(
    result.data.every((r) => r.age_days >= 3 && ['Open', 'In progress'].includes(r.status)),
  );
  assert.deepEqual(
    result.sources.map((s) => s.dataset),
    ['complaints', 'customers'],
  );
});

test('overdue by due date, most overdue first, respects as_of', async () => {
  const result = await overdueItems(sky(), complaints(), { limit: 50 }, staff);
  const days = result.data.map((r) => r.days_overdue);
  assert.ok(days.every((d) => d > 0));
  assert.deepEqual(
    days,
    [...days].sort((a, b) => b - a),
  );
  const early = await overdueItems(sky(), complaints(), { as_of: '2026-11-01', limit: 50 }, staff);
  assert.equal(early.rowsMatched, 0);
});

test('overdue rejects unknown or unreadable linked fields and untracked datasets', async () => {
  await assert.rejects(
    () => overdueItems(sky(), complaints(), { linked: { 'customers.email': 'x' } }, staff),
    /cannot filter on linked field/,
  );
  await assert.rejects(
    () => overdueItems(sky(), sky().datasets.get('flights'), {}, staff),
    /no open and closed states/,
  );
  await assert.rejects(
    () => overdueItems(sky(), complaints(), {}, ctxFor('public')),
    /not available/,
  );
});

test('leads use the follow-up date as due date and need a reference date', async () => {
  const glow = await presetServer('glow');
  const leads = glow.datasets.get('leads');
  const noToday = { ...ctxFor('staff'), today: undefined };
  await assert.rejects(() => overdueItems(glow, leads, {}, noToday), /as_of/);
  const result = await overdueItems(
    glow,
    leads,
    { as_of: '2026-12-07', limit: 50 },
    ctxFor('staff'),
  );
  assert.ok(result.data.every((r) => r.next_follow_up < '2026-12-07' && r.days_overdue > 0));
  await assert.rejects(
    () => overdueItems(glow, leads, { older_than_days: 2 }, staff),
    /no opened date/,
  );
});

test('linked fields exclude masked and key columns, and follow the caller scope', async () => {
  const fields = [...linkedFields(sky(), 'complaints', 'staff').keys()];
  assert.ok(fields.includes('customers.loyalty_tier'));
  assert.ok(!fields.includes('customers.email'));
  assert.ok(!fields.includes('customers.customer_id'));
  assert.deepEqual([...linkedFields(sky(), 'complaints', 'public').keys()], []);
});

test('tools only where open and closed states are known', async () => {
  const tools = statusTools(sky());
  assert.deepEqual(
    tools.map((t) => t.name),
    ['status_breakdown_complaints', 'overdue_complaints'],
  );
  assert.ok(
    tools.every((t) => t.goalMatch),
    'support and operations goals match',
  );
  const overdue = tools.at(-1);
  assert.equal(overdue.scope, 'staff');
  assert.ok(
    overdue.inputSchema.safeParse({ linked: { 'customers.loyalty_tier': 'Gold' } }).success,
  );
  assert.ok(!overdue.inputSchema.safeParse({ linked: { 'customers.email': 'a' } }).success);
  const flights = await statusBreakdown(sky(), sky().datasets.get('flights'), {}, ctxFor('public'));
  assert.equal(flights.rowsMatched, (await rowsOf(sky().datasets.get('flights'))).length);
  assert.ok(flights.data.some((d) => d.status === 'Cancelled' && d.state === 'closed'));
  assert.equal((await presetServer('glow')).goals.includes('sales'), true);
  assert.ok(statusTools(await presetServer('glow')).every((t) => t.goalMatch));
  const hidden = await freshPresetServer('skyroute', {
    fieldAccess: { complaints: { status: 'hidden' }, flights: { status: 'internal' } },
  });
  const hiddenNames = statusTools(hidden).map((t) => t.name);
  assert.deepEqual(hiddenNames, [], 'a hidden status is never used');
  await assert.rejects(
    () => statusBreakdown(hidden, hidden.datasets.get('complaints'), {}, staff),
    /does not track a status you can see/,
  );
  await assert.rejects(
    () => statusBreakdown(hidden, hidden.datasets.get('flights'), {}, ctxFor('public')),
    /does not track a status you can see/,
  );
});

test('a hidden due date is not used to decide what is overdue', async () => {
  const server = await freshPresetServer('skyroute', {
    fieldAccess: { complaints: { due_by: 'hidden' } },
  });
  const tools = statusTools(server).map((t) => t.name);
  assert.ok(tools.includes('overdue_complaints'), 'opened date still allows age-based lists');
  await assert.rejects(
    () => overdueItems(server, server.datasets.get('complaints'), {}, staff),
    /older_than_days/,
  );
  const aged = await overdueItems(
    server,
    server.datasets.get('complaints'),
    { older_than_days: 3 },
    staff,
  );
  assert.ok(aged.data.every((r) => r.due_by === undefined && r.days_overdue === undefined));
});
