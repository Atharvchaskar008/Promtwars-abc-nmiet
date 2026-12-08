import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore, seedDemoServers } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { createPresetServer } from '../helpers/api.js';
import { connectMcp, listen } from '../helpers/mcp.js';

const withDemos = async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  await seedDemoServers(store, { clock });
  return { store, app: testApp({ store, clock }) };
};
const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

test('the public endpoint is anonymous, read-only and lists public tools only', async () => {
  const { store, app } = await withDemos();
  const { base, close } = await listen(app);
  try {
    const client = await connectMcp(`${base}/mcp/demo-skyroute/public`);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('search_flights') && names.includes('search_knowledge'));
    assert.ok(!names.some((n) => /customers|complaints|propose|confirm/.test(n)));
    assert.ok(tools.every((t) => t.annotations.readOnlyHint === true));
    const result = await client.callTool({
      name: 'search_knowledge',
      arguments: { query: 'delayed bag' },
    });
    assert.equal(result.structuredContent.sources[0].document, 'baggage_policy');
    const denied = await client
      .callTool({ name: 'search_customers', arguments: {} })
      .catch((e) => e);
    assert.ok(denied instanceof Error || denied.isError, 'internal tools cannot be called');
    await client.close();
    const call = store
      .get('demo-skyroute')
      .audit.entries()
      .find((e) => e.type === 'tool_call');
    assert.deepEqual(call.actor, { kind: 'public', label: 'anonymous' });
  } finally {
    await close();
  }
});

test('private servers have no public endpoint', async () => {
  const { app } = await withDemos();
  const res = await request(app).post('/mcp/demo-glow/public').send(rpc);
  assert.equal(res.status, 404);
  assert.equal(
    (await request(app).post('/mcp/s-00000000000000000000/public').send(rpc)).status,
    404,
  );
  assert.equal((await request(app).get('/mcp/demo-skyroute/public')).status, 405);
});

test('a user server switches its public endpoint with its mode', async () => {
  const { store, app } = await withDemos();
  const id = await createPresetServer(app, 'tok-owner', 'exchange');
  const { base, close } = await listen(app);
  try {
    const client = await connectMcp(`${base}/mcp/${id}/public`);
    assert.ok((await client.listTools()).tools.some((t) => t.name === 'top_movers'));
    await client.close();
  } finally {
    await close();
  }
  store.get(id).mode = 'private';
  assert.equal((await request(app).post(`/mcp/${id}/public`).send(rpc)).status, 404);
});

test('GET /api/demos lists the demos; a demo blueprint has no row samples', async () => {
  const { app } = await withDemos();
  const list = await request(app).get('/api/demos');
  assert.deepEqual(
    list.body.demos.map((d) => [d.id, d.publicUrl !== null]),
    [
      ['demo-skyroute', true],
      ['demo-glow', false],
      ['demo-exchange', true],
    ],
  );
  const res = await request(app).get('/api/demos/demo-skyroute');
  assert.equal(res.status, 200);
  const { demo } = res.body;
  assert.equal(demo.mcp.publicUrl, 'http://localhost:8080/mcp/demo-skyroute/public');
  const email = demo.datasets
    .find((d) => d.name === 'customers')
    .columns.find((c) => c.name === 'email');
  assert.deepEqual(email, {
    name: 'email',
    type: 'email',
    level: 'restricted',
    personal: 'email',
    values: null,
  });
  assert.equal(JSON.stringify(demo).includes('sampleValues'), false);
  assert.ok(demo.publicTools.every((t) => t.scope === 'public'));
  assert.ok(demo.decisions.some((d) => d.name === 'overdue_complaints' && d.reason));
  assert.equal((await request(app).get('/api/demos/nope')).status, 404);
});

test('the demo tool runner runs public tools only', async () => {
  const { app } = await withDemos();
  const ok = await request(app)
    .post('/api/demos/demo-exchange/tools/top_movers/run')
    .send({ args: { limit: 3 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.isError, false);
  assert.equal(ok.body.result.data.length, 3);
  const invalid = await request(app)
    .post('/api/demos/demo-exchange/tools/top_movers/run')
    .send({ args: { limit: 999 } });
  assert.equal(invalid.body.isError, true);
  const internal = await request(app)
    .post('/api/demos/demo-skyroute/tools/search_customers/run')
    .send({});
  assert.equal(internal.status, 404);
  const privateDemo = await request(app)
    .post('/api/demos/demo-glow/tools/about_server/run')
    .send({});
  assert.equal(privateDemo.status, 404);
  const badBody = await request(app)
    .post('/api/demos/demo-exchange/tools/top_movers/run')
    .send({ args: [], extra: 1 });
  assert.equal(badBody.status, 400);
});

test('user servers are not demos; public cards exist only in public mode', async () => {
  const { app } = await withDemos();
  const id = await createPresetServer(app, 'tok-owner', 'skyroute');
  assert.equal((await request(app).get(`/api/demos/${id}`)).status, 404);
  const card = await request(app).get(`/api/public/${id}`);
  assert.equal(card.status, 200);
  assert.equal(card.body.server.publicUrl, `http://localhost:8080/mcp/${id}/public`);
  assert.ok(card.body.server.tools.every((t) => !('reason' in t)));
  assert.match(card.body.server.terms.join(' '), /Read-only/);
  assert.equal((await request(app).get('/api/public/demo-glow')).status, 404);
  assert.equal((await request(app).get('/api/public/nope')).status, 404);
});
