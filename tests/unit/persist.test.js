import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { restoreServer, serializeServer } from '../../src/store/persist.js';
import { as, createPresetServer } from '../helpers/api.js';
import { approvedCode, connectWithOAuth } from '../helpers/oauth.js';
import { testApp, testClock } from '../helpers/setup.js';

const mcp = (app, { id, secret }, method, params = {}) =>
  request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', `Bearer ${secret}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params });
const call = (app, credential, name, args) =>
  mcp(app, credential, 'tools/call', { name, arguments: args });

/** A server with every kind of lasting state: members, keys, OAuth, changes, settings, audit. */
async function busyServer() {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner');
  const owner = as(app, 'tok-owner');
  await owner
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  await owner.patch(`/api/servers/${id}/settings`).send({ disabledTools: ['search_flights'] });
  const key = (await owner.post(`/api/servers/${id}/keys`).send({ label: 'cli', scope: 'editor' }))
    .body.secret;
  const { tokens } = await connectWithOAuth(app, id);
  await approvedCode(app, id);
  const applied = await call(app, { id, secret: key }, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'Resolved' },
  });
  await call(app, { id, secret: key }, 'confirm_change', {
    change_id: applied.body.result.structuredContent.data[0].change_id,
  });
  const pending = await call(app, { id, secret: key }, 'propose_update_complaints', {
    complaint_id: 'C-102',
    changes: { notes: 'Customer called back.' },
  });
  assert.equal(pending.body.result.isError, undefined, JSON.stringify(pending.body));
  return { store, app, id, key, tokens, server: store.get(id) };
}

test('a server survives a save and restore with every lasting field', async () => {
  const { store, id, key, tokens, server } = await busyServer();
  const doc = serializeServer(server);
  assert.equal(doc.members.length, 1);
  assert.equal(doc.keys.length, 1);
  for (const map of ['clients', 'codes', 'grants', 'tokens']) {
    assert.ok(doc.oauth[map].length > 0, `oauth.${map}`);
  }
  assert.equal(doc.changes.pending.length, 1);
  assert.equal(doc.changes.log.length, 1);
  assert.ok(doc.audit.entries.length > 3);
  assert.ok(!('internalTokens' in doc) && !('design' in doc));

  const text = JSON.stringify(doc);
  for (const secret of [key, tokens.access_token, tokens.refresh_token]) {
    assert.ok(!text.includes(secret), 'secrets are never saved, only their hashes');
  }
  assert.ok(!text.includes('"rows"') || !doc.datasets.some((d) => 'rows' in d), 'no table rows');

  const restored = restoreServer(JSON.parse(text), { engine: store.engine });
  assert.deepEqual(serializeServer(restored), doc);
  assert.equal(restored.design.manifestHash, server.design.manifestHash);
  assert.equal(restored.audit.verify().valid, true);
  restored.audit.append({ at: Date.now(), type: 'test', actor: { kind: 'owner', label: 'x' } });
  assert.equal(restored.audit.verify().valid, true, 'the chain continues after a restore');
  assert.equal(restored.audit.total(), server.audit.total() + 1);
  assert.equal(restored.internalTokens.size, 0);
  assert.equal(restored.id, id);
});

test('a restored server answers MCP calls with its old key and OAuth token', async () => {
  const { store, id, key, tokens, server } = await busyServer();
  const doc = JSON.parse(JSON.stringify(serializeServer(server)));
  const clock = testClock();
  const fresh = createMemoryStore({ clock, engine: store.engine });
  fresh.add(restoreServer(doc, { engine: store.engine }));
  const app = testApp({ store: fresh, clock });
  const listed = await mcp(app, { id, secret: key }, 'tools/list');
  assert.equal(listed.status, 200);
  const names = listed.body.result.tools.map((t) => t.name);
  assert.ok(names.includes('confirm_change') && !names.includes('search_flights'));
  const viaOAuth = await call(app, { id, secret: tokens.access_token }, 'get_complaint', {
    id: 'C-101',
  });
  assert.equal(
    viaOAuth.body.result?.isError,
    undefined,
    JSON.stringify(viaOAuth.body).slice(0, 400),
  );
  assert.equal(viaOAuth.body.result.structuredContent.data[0].status, 'Resolved');
  const staff = await as(app, 'tok-staff').get('/api/me/servers');
  assert.deepEqual(
    staff.body.servers.map((s) => [s.id, s.role]),
    [[id, 'staff']],
  );
});

test('a server saved mid-build comes back failed with a clear message', async () => {
  const { store, server } = await busyServer();
  const doc = { ...serializeServer(server), status: 'building' };
  const restored = restoreServer(doc, { engine: store.engine });
  assert.equal(restored.status, 'failed');
  assert.match(restored.error, /restarted while this server was loading/);
  const legacy = restoreServer(
    { ...serializeServer(server), status: null },
    { engine: store.engine },
  );
  assert.equal(legacy.status, 'ready');
});
