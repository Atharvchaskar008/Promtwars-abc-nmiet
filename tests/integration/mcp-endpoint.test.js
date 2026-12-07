import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { connectMcp, listen } from '../helpers/mcp.js';

const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const fakeKey = `ack_${'A'.repeat(43)}`;

const setup = async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const key = async (token, scope) =>
    (await as(app, token).post(`/api/servers/${id}/keys`).send({ label: 'cli', scope })).body;
  return { store, app, id, key };
};

test('no credential: 401 with a challenge that points at the resource metadata', async () => {
  const { app, id } = await setup();
  const res = await request(app).post(`/mcp/${id}`).send(rpc);
  assert.equal(res.status, 401);
  assert.equal(
    res.headers['www-authenticate'],
    `Bearer resource_metadata="http://localhost:8080/.well-known/oauth-protected-resource/mcp/${id}", scope="agentcraft.read agentcraft.write"`,
  );
  assert.equal(res.body.error.code, -32001);
  const bad = await request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', `Bearer ${fakeKey}`)
    .send(rpc);
  assert.equal(bad.status, 401);
  assert.match(bad.headers['www-authenticate'], /error="invalid_token"/);
  const firebase = await request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', 'Bearer tok-owner')
    .send(rpc);
  assert.equal(firebase.status, 401, 'website sign-in tokens do not work on MCP');
});

test('unknown servers are 404; GET and DELETE are 405; CORS is open only here', async () => {
  const { app, id } = await setup();
  assert.equal((await request(app).post('/mcp/s-00000000000000000000').send(rpc)).status, 404);
  assert.equal((await request(app).post('/mcp/..%2Fapi').send(rpc)).status, 404);
  for (const method of ['get', 'delete']) {
    const res = await request(app)[method](`/mcp/${id}`);
    assert.equal(res.status, 405);
    assert.equal(res.headers.allow, 'POST');
  }
  const preflight = await request(app)
    .options(`/mcp/${id}`)
    .set('Origin', 'https://inspector.example')
    .set('Access-Control-Request-Method', 'POST');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], '*');
  assert.match(preflight.headers['access-control-allow-headers'], /Mcp-Protocol-Version/);
  assert.match(preflight.headers['access-control-expose-headers'], /WWW-Authenticate/);
  const api = await request(app).get('/api/presets').set('Origin', 'https://evil.example');
  assert.equal(api.headers['access-control-allow-origin'], undefined);
});

test('a personal key lists the tools of its scope and calls are audited', async () => {
  const { app, id, key, store } = await setup();
  const { base, close } = await listen(app);
  try {
    const owner = await key('tok-owner', 'editor');
    const staff = await key('tok-staff', 'staff');
    const publicKey = await key('tok-owner', 'public');
    const names = async (secret) => {
      const client = await connectMcp(`${base}/mcp/${id}`, secret);
      const { tools } = await client.listTools();
      await client.close();
      return tools.map((t) => t.name);
    };
    const [editorTools, staffTools, publicTools] = await Promise.all([
      names(owner.secret),
      names(staff.secret),
      names(publicKey.secret),
    ]);
    assert.ok(staffTools.includes('search_customers'));
    assert.ok(!publicTools.includes('search_customers'));
    assert.ok(publicTools.includes('search_flights'));
    assert.ok(editorTools.length >= staffTools.length && staffTools.length > publicTools.length);

    const client = await connectMcp(`${base}/mcp/${id}`, staff.secret);
    const result = await client.callTool({
      name: 'search_customers',
      arguments: { filters: { email: 'pooja.deshpande0@example.com' } },
    });
    await client.close();
    assert.equal(result.structuredContent.rows_matched, 1);
    assert.match(result.structuredContent.data[0].email, /^po\*\*\*@/);
    const call = store
      .get(id)
      .audit.entries()
      .find((e) => e.type === 'tool_call');
    assert.equal(call.actor.label, 'staff@acme.example · cli');
    assert.deepEqual(call.details.args.filters, { email: '[masked]' });
    assert.equal(call.details.outcome, 'ok');
    assert.deepEqual(store.get(id).audit.verify(), { valid: true, brokenAt: null });
  } finally {
    await close();
  }
});

test('keys are bound to their server and follow the holder’s role', async () => {
  const { app, id, key } = await setup();
  const other = await createPresetServer(app, 'tok-owner', 'exchange');
  const staff = await key('tok-staff', 'staff');
  const cross = await request(app)
    .post(`/mcp/${other}`)
    .set('Authorization', `Bearer ${staff.secret}`)
    .send(rpc);
  assert.equal(cross.status, 401, 'a key for one server is useless on another');
  const members = await as(app, 'tok-owner').get(`/api/servers/${id}/members`);
  await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${members.body.members[0].id}`);
  const removed = await request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', `Bearer ${staff.secret}`)
    .send(rpc);
  assert.equal(removed.status, 401, 'removing a member stops their keys at once');
});
