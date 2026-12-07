import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { issueInternalToken } from '../../src/access/internal-token.js';
import { probeMcp } from '../../src/routes/test-tools.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

const setup = async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  return { clock, store, app, id };
};

test('"Test my server" makes a real MCP call with a token nobody sees', async () => {
  const { store, app, id } = await setup();
  const owner = await as(app, 'tok-owner').post(`/api/servers/${id}/test`);
  assert.equal(owner.status, 200);
  assert.equal(owner.body.reachable, true, JSON.stringify(owner.body));
  assert.equal(owner.body.scope, 'editor');
  assert.equal(owner.body.toolCount, store.get(id).design.tools.length);
  assert.equal(owner.body.sample[0], 'about_server');
  assert.deepEqual(owner.body.call, { tool: 'about_server', ok: true });
  assert.ok(owner.body.latencyMs >= 0);
  assert.doesNotMatch(JSON.stringify(owner.body), /ait_/);
  assert.equal(store.get(id).internalTokens.size, 0, 'the token ends with the test');

  const staff = await as(app, 'tok-staff').post(`/api/servers/${id}/test`);
  assert.equal(staff.body.scope, 'staff');
  assert.equal(staff.body.toolCount, store.get(id).design.counts.by_scope.staff);
  const call = store
    .get(id)
    .audit.entries()
    .findLast((e) => e.type === 'tool_call');
  assert.deepEqual(call.actor, { kind: 'internal', label: 'staff@acme.example · connection test' });
  assert.equal((await as(app, 'tok-stranger').post(`/api/servers/${id}/test`)).status, 404);
});

test('internal tokens last a minute, work only on their server, and never on /api', async () => {
  const { clock, store, app, id } = await setup();
  const other = await createPresetServer(app, 'tok-owner', 'exchange');
  const options = {
    pepper: 'test-pepper-0123456789-abcdefghijklmnopqrstuvwxyz',
    now: clock.now(),
    ttlMs: 60_000,
  };
  const token = issueInternalToken(
    store.get(id),
    { scope: 'staff', label: 't', uid: 'u' },
    options,
  );
  const mcp = (serverId) =>
    request(app)
      .post(`/mcp/${serverId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('Mcp-Protocol-Version', '2025-11-25')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal((await mcp(id)).status, 200);
  assert.equal((await mcp(other)).status, 401);
  const api = await request(app).get('/api/me').set('Authorization', `Bearer ${token}`);
  assert.equal(api.status, 401);
  clock.advance(60_000);
  assert.equal((await mcp(id)).status, 401);
});

test('an unreachable MCP URL is reported, not thrown', async () => {
  const result = await probeMcp('http://127.0.0.1:9/mcp/x', 'ait_x', { timeoutMs: 2_000 });
  assert.equal(result.reachable, false);
  assert.ok(result.error.length > 0);
});

test('the owner runs any tool as any audience and sees exactly what it would get', async () => {
  const { store, app, id } = await setup();
  const run = (tool, body, token = 'tok-owner') =>
    as(app, token).post(`/api/servers/${id}/tools/${tool}/run`).send(body);
  const staff = await run('search_customers', {
    as: 'staff',
    args: { filters: { email: 'pooja.deshpande0@example.com' } },
  });
  assert.equal(staff.status, 200);
  assert.equal(staff.body.isError, false);
  assert.match(staff.body.result.data[0].email, /^po\*\*\*@/);
  assert.equal(staff.body.as, 'staff');
  const pub = await run('search_flights', { as: 'public', args: { limit: 1 } });
  assert.equal(pub.body.result.data.length, 1);
  const hidden = await run('search_customers', { as: 'public', args: {} });
  assert.equal(hidden.status, 404);
  assert.match(hidden.body.error.message, /not available to public/);
  const invalid = await run('search_flights', { as: 'public', args: { limit: 'x' } });
  assert.equal(invalid.body.isError, true);
  assert.equal((await run('search_flights', { as: 'admin' })).status, 400);
  assert.equal((await run('search_flights', { as: 'public' }, 'tok-staff')).status, 403);
  const entry = store
    .get(id)
    .audit.entries()
    .findLast((e) => e.type === 'tool_call');
  assert.equal(entry.actor.label, 'owner@acme.example · tool tester as public');
});
