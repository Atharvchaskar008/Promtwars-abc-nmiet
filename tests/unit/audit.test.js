import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  actorFromUser,
  canonicalJson,
  createAuditLog,
  summarizeArgs,
} from '../../src/access/audit.js';
import { setFieldLevels } from '../../src/access/masking.js';
import { freshPresetServer, presetServer } from '../helpers/servers.js';
import { USERS } from '../helpers/auth.js';

const actor = { kind: 'owner', label: 'owner@acme.example' };
const filled = (count, size = 1000) => {
  const log = createAuditLog({ serverId: 's-1', createdAt: 0, size });
  for (let i = 0; i < count; i += 1) {
    log.append({ at: i * 1000, type: 'tool_call', actor, details: { tool: 't', rows: i } });
  }
  return log;
};

test('canonical JSON sorts keys at every level', async () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }),
    '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}',
  );
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson(undefined), 'null');
});

test('entries are chained and verify', async () => {
  const log = filled(5);
  const entries = log.entries();
  assert.equal(entries.length, 5);
  assert.equal(entries[0].seq, 1);
  assert.equal(entries[1].prevHash, entries[0].hash);
  assert.match(entries[0].hash, /^[0-9a-f]{64}$/);
  assert.equal(entries[4].at, '1970-01-01T00:00:04.000Z');
  assert.deepEqual(log.verify(), { valid: true, brokenAt: null });
});

test('tampering is detected at the exact entry', async () => {
  const edited = filled(10);
  edited.entries()[6].details.rows = 999;
  assert.deepEqual(edited.verify(), { valid: false, brokenAt: 6 });

  const relinked = filled(10);
  const e = relinked.entries();
  e[3].actor = { kind: 'owner', label: 'someone-else' };
  e[3].hash = 'f'.repeat(64);
  assert.deepEqual(relinked.verify(), { valid: false, brokenAt: 3 });

  const first = filled(3);
  first.entries()[0].prevHash = '0'.repeat(64);
  assert.deepEqual(first.verify(), { valid: false, brokenAt: 0 });
});

test('the ring keeps the newest entries and still verifies', async () => {
  const log = filled(1005);
  const entries = log.entries();
  assert.equal(entries.length, 1000);
  assert.equal(entries[0].seq, 6);
  assert.equal(log.total(), 1005);
  assert.deepEqual(log.verify(), { valid: true, brokenAt: null });
  const small = filled(7, 3);
  assert.deepEqual(
    small.entries().map((x) => x.seq),
    [5, 6, 7],
  );
  assert.deepEqual(small.verify(), { valid: true, brokenAt: null });
});

test('the same history on another server hashes differently', async () => {
  const a = createAuditLog({ serverId: 's-a', createdAt: 0 });
  const b = createAuditLog({ serverId: 's-b', createdAt: 0 });
  const event = { at: 0, type: 'x', actor };
  assert.notEqual(a.append(event).hash, b.append(event).hash);
});

test('audit arguments never keep restricted values', async () => {
  const server = await freshPresetServer('skyroute');
  setFieldLevels(server, { flights: { aircraft: 'hidden' } });
  const summary = summarizeArgs(server, {
    query: 'pooja.deshpande0@example.com',
    filters: { email: 'pooja.deshpande0@example.com', loyalty_tier: 'Gold', aircraft: '737' },
    linked: { 'customers.phone': '9666607050', 'customers.loyalty_tier': 'Gold' },
    note: 'call 9666607050',
    symbols: ['A', 'B'],
    long: 'x'.repeat(100),
    deep: { a: { b: { c: { d: 1 } } } },
    limit: 5,
  });
  assert.equal(summary.query, 'po***@example.com');
  assert.deepEqual(summary.filters, {
    email: '[masked]',
    loyalty_tier: 'Gold',
    aircraft: '[masked]',
  });
  assert.deepEqual(summary.linked, {
    'customers.phone': '[masked]',
    'customers.loyalty_tier': 'Gold',
  });
  assert.equal(summary.long.length, 61);
  assert.deepEqual(summary.deep, { a: { b: '[…]' } });
  assert.equal(summary.limit, 5);
  assert.deepEqual(summarizeArgs(await presetServer('exchange'), {}), {});
});

test('actors are labelled without secrets', async () => {
  assert.deepEqual(actorFromUser(USERS['tok-owner'], 'owner'), {
    kind: 'owner',
    label: 'owner@acme.example',
  });
  assert.deepEqual(actorFromUser(USERS['tok-guest'], 'owner'), {
    kind: 'owner',
    label: 'guest owner',
  });
  assert.equal(actorFromUser(USERS['tok-staff'], 'staff').kind, 'member');
});
