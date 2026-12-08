import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore, seedDemoServers } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

const csv =
  'order_id,customer,amount,order_date\nO-1,Asha,1200,2026-12-01\nO-2,Ravi,800,2026-12-02\n';
const body = (extra = {}) => ({
  name: 'Acme Orders',
  purpose: 'Answer questions about orders',
  goals: ['sales'],
  tables: [{ name: 'orders.csv', content: csv }],
  ...extra,
});

test('GET /api/presets lists the demo presets', async () => {
  const res = await request(testApp()).get('/api/presets');
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.presets.map((p) => p.id),
    ['skyroute', 'glow', 'exchange'],
  );
});

test('create from upload returns 201 with the owner blueprint', async () => {
  const app = testApp();
  const res = await as(app, 'tok-owner').post('/api/servers').send(body());
  assert.equal(res.status, 201);
  const { server, blueprint } = res.body;
  assert.match(server.id, /^s-[0-9a-f]{20}$/);
  assert.equal(res.headers.location, `/api/servers/${server.id}`);
  assert.equal(server.role, 'owner');
  assert.equal(server.mcp.url, `http://localhost:8080/mcp/${server.id}`);
  assert.equal(server.mcp.publicUrl, null, 'private by default');
  assert.equal(blueprint.scope, 'editor');
  assert.equal(server.status, 'ready', 'small inline tables build at once');
  assert.deepEqual([blueprint.status, blueprint.progress, blueprint.error], ['ready', null, null]);
  assert.equal(blueprint.datasets[0].columns.find((c) => c.name === 'amount').type, 'currency');
  assert.ok(blueprint.tools.some((t) => t.name === 'aggregate_orders' && t.reason));
  assert.ok(blueprint.decisions.length >= blueprint.tools.length);
  assert.match(blueprint.manifestHash, /^[0-9a-f]{64}$/);
  assert.equal(blueprint.expiresAt, '2026-12-08T06:30:00.000Z');
});

test('upload errors: 400 for bad input, 413 for an oversized table, 401 without sign-in', async () => {
  const app = testApp();
  const missing = await as(app, 'tok-owner')
    .post('/api/servers')
    .send(body({ tables: [] }));
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, 'VALIDATION_ERROR');
  const badCsv = await as(app, 'tok-owner')
    .post('/api/servers')
    .send(body({ tables: [{ name: 'x', content: 'a,a\n1,2\n' }] }));
  assert.equal(badCsv.status, 400);
  assert.match(badCsv.body.error.message, /Table "x"/);
  const big = 'a,b\n' + '1234567890,1234567890\n'.repeat(100_000);
  const tooBig = await as(app, 'tok-owner')
    .post('/api/servers')
    .send(body({ tables: [{ name: 'big', content: big }] }));
  assert.equal(tooBig.status, 413);
  const anon = await request(app).post('/api/servers').send(body());
  assert.equal(anon.status, 401);
});

test('create from a preset; unknown presets are 404', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner', 'skyroute');
  const res = await as(app, 'tok-owner').get(`/api/servers/${id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.blueprint.mode, 'public');
  assert.equal(res.body.blueprint.mcp.publicUrl, `http://localhost:8080/mcp/${id}/public`);
  const email = res.body.blueprint.datasets
    .find((d) => d.name === 'customers')
    .columns.find((c) => c.name === 'email');
  assert.equal(email.level, 'restricted');
  assert.ok(
    email.sampleValues.every((v) => v.includes('***')),
    'samples are masked',
  );
  const unknown = await as(app, 'tok-owner').post('/api/servers/from-preset/nope');
  assert.equal(unknown.status, 404);
});

test('strangers and unknown ids get the same 404', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  for (const [token, path] of [
    ['tok-stranger', `/api/servers/${id}`],
    ['tok-unverified', `/api/servers/${id}`],
    ['tok-owner', '/api/servers/s-00000000000000000000'],
    ['tok-owner', '/api/servers/..%2F..%2Fetc'],
  ]) {
    const res = await as(app, token).get(path);
    assert.equal(res.status, 404, `${token} ${path}`);
    assert.deepEqual(res.body, { error: { code: 'NOT_FOUND', message: 'Server not found' } });
  }
});

test('members see a limited blueprint and cannot delete', async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  store.get(id).members.set('staff@acme.example', { role: 'staff' });
  const res = await as(app, 'tok-staff').get(`/api/servers/${id}`);
  assert.equal(res.status, 200);
  const bp = res.body.blueprint;
  assert.equal(bp.role, 'staff');
  assert.equal(bp.settings, undefined);
  assert.equal(bp.decisions, undefined);
  assert.ok(bp.tools.every((t) => t.scope !== 'editor'));
  const customers = bp.datasets.find((d) => d.name === 'customers');
  assert.equal(customers.columns.find((c) => c.name === 'email').masked, true);
  assert.equal(customers.columns[0].sampleValues, undefined);
  const del = await as(app, 'tok-staff').delete(`/api/servers/${id}`);
  assert.equal(del.status, 403);
  const mine = await as(app, 'tok-staff').get('/api/me/servers');
  assert.deepEqual(
    mine.body.servers.map((s) => [s.id, s.role]),
    [[id, 'staff']],
  );
});

test('guests can own two servers; the owner list skips demo servers', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  await seedDemoServers(store, { clock });
  const app = testApp({ store, clock });
  await createPresetServer(app, 'tok-guest', 'exchange');
  await createPresetServer(app, 'tok-guest', 'exchange');
  const third = await as(app, 'tok-guest').post('/api/servers/from-preset/exchange');
  assert.equal(third.status, 409);
  assert.equal(third.body.error.code, 'LIMIT_REACHED');
  const list = await as(app, 'tok-guest').get('/api/me/servers');
  assert.equal(list.body.servers.length, 2);
  assert.ok(list.body.servers.every((s) => s.role === 'owner' && !s.id.startsWith('demo-')));
  const demo = await as(app, 'tok-owner').get('/api/servers/demo-skyroute');
  assert.equal(demo.status, 404, 'nobody manages demo servers');
});

test('the owner deletes a server and it is gone', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner', 'exchange');
  assert.equal((await as(app, 'tok-stranger').delete(`/api/servers/${id}`)).status, 404);
  assert.equal((await as(app, 'tok-owner').delete(`/api/servers/${id}`)).status, 204);
  assert.equal((await as(app, 'tok-owner').get(`/api/servers/${id}`)).status, 404);
});
