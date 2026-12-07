import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { z } from 'zod';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

const setup = async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const patch = (body, token = 'tok-owner') =>
    as(app, token).patch(`/api/servers/${id}/settings`).send(body);
  return { store, app, id, patch };
};

const toolNames = (store, id, scope) =>
  store
    .get(id)
    .design.tools.filter((t) => scope === 'editor' || t.scope !== 'editor')
    .filter((t) => scope !== 'public' || t.scope === 'public')
    .map((t) => t.name);

test('the owner reads the settings; members and strangers cannot', async () => {
  const { app, id } = await setup();
  const res = await as(app, 'tok-owner').get(`/api/servers/${id}/settings`);
  assert.equal(res.status, 200);
  const { settings } = res.body;
  assert.equal(settings.mode, 'public', 'SkyRoute starts in public mode');
  assert.equal(settings.audiences.datasets.customers, 'internal');
  assert.equal(settings.fieldLevels.customers.email, 'restricted');
  assert.equal(settings.editable.complaints, true);
  assert.deepEqual(settings.disabledTools, []);
  assert.equal((await as(app, 'tok-staff').get(`/api/servers/${id}/settings`)).status, 403);
  assert.equal((await as(app, 'tok-stranger').get(`/api/servers/${id}/settings`)).status, 404);
});

test('mode and audiences open the public endpoint and its tools', async () => {
  const { store, app, id, patch } = await setup();
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await patch({ mode: 'private' })).status, 200);
  assert.equal((await request(app).post(`/mcp/${id}/public`).send(rpc)).status, 404);
  const res = await patch({ mode: 'public', audiences: { datasets: { complaints: 'public' } } });
  assert.equal(res.status, 200);
  assert.equal(res.body.settings.mode, 'public');
  assert.notEqual(res.body.manifestHash, undefined);
  assert.ok(toolNames(store, id, 'public').some((n) => n.includes('complaints')));
  const open = await request(app)
    .post(`/mcp/${id}/public`)
    .set('Accept', 'application/json, text/event-stream')
    .set('Mcp-Protocol-Version', '2025-06-18')
    .send(rpc);
  assert.equal(open.status, 200);
});

test('field levels change what tools return, with a warning for public personal data', async () => {
  const { store, id, patch } = await setup();
  const before = store.get(id).design.manifestHash;
  const filters = () =>
    Object.keys(
      z.toJSONSchema(store.get(id).design.byName.get('search_customers').inputSchema).properties
        .filters.properties,
    );
  assert.ok(filters().includes('email'), 'restricted: exact-match filter allowed');
  const res = await patch({ fieldLevels: { customers: { email: 'hidden', phone: 'public' } } });
  assert.equal(res.status, 200);
  assert.equal(res.body.settings.fieldLevels.customers.email, 'hidden');
  assert.match(res.body.warnings[0], /customers\.phone" holds personal data \(phone\)/);
  assert.notEqual(res.body.manifestHash, before, 'tool schemas follow the new levels');
  assert.ok(!filters().includes('email'), 'hidden fields cannot be filtered on');
  assert.ok(filters().includes('phone'));
});

test('editable tables add write tools; tables without a record key cannot be editable', async () => {
  const { store, app, id, patch } = await setup();
  const res = await patch({ editable: { complaints: false } });
  assert.equal(res.body.settings.editable.complaints, false);
  assert.ok(!toolNames(store, id, 'editor').some((n) => n.startsWith('propose_')));
  const upload = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({
      name: 'Notes Co',
      purpose: 'Notes',
      goals: ['operations'],
      tables: [{ name: 'notes', content: 'topic,note\na,x\na,y\nb,z\n' }],
    });
  assert.equal(upload.status, 201);
  const noKey = await as(app, 'tok-owner')
    .patch(`/api/servers/${upload.body.server.id}/settings`)
    .send({ editable: { notes: true } });
  assert.equal(noKey.status, 400);
  assert.match(noKey.body.error.message, /no record key/);
});

test('tools can be switched off, but not about_server or unknown names', async () => {
  const { store, id, patch } = await setup();
  const res = await patch({ disabledTools: ['search_flights', 'search_flights'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.settings.disabledTools, ['search_flights']);
  assert.ok(!toolNames(store, id, 'editor').includes('search_flights'));
  const decision = store.get(id).design.decisions.find((d) => d.name === 'search_flights');
  assert.equal(decision.status, 'disabled');
  assert.match((await patch({ disabledTools: ['about_server'] })).body.error.message, /stays on/);
  assert.match(
    (await patch({ disabledTools: ['nope'] })).body.error.message,
    /Unknown tools: nope/,
  );
  assert.ok((await patch({ disabledTools: [] })).body.counts.enabled > res.body.counts.enabled - 1);
});

test('domain rules give a whole company access', async () => {
  const { app, id, patch } = await setup();
  assert.equal((await as(app, 'tok-editor').get(`/api/servers/${id}`)).status, 404);
  const res = await patch({ domainRules: [{ domain: 'acme.example', role: 'staff' }] });
  assert.deepEqual(res.body.settings.domainRules, [{ domain: 'acme.example', role: 'staff' }]);
  const now = await as(app, 'tok-editor').get(`/api/servers/${id}`);
  assert.equal(now.status, 200);
  assert.equal(now.body.blueprint.role, 'staff');
});

test('changes are all-or-nothing, validated, and audited', async () => {
  const { store, id, patch } = await setup();
  const hash = store.get(id).design.manifestHash;
  const bad = await patch({
    mode: 'private',
    audiences: { datasets: { flights: 'internal' } },
    fieldLevels: { customers: { customer_id: 'hidden' } },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /record key/);
  const server = store.get(id);
  assert.equal(server.mode, 'public', 'nothing applied');
  assert.equal(server.datasets.get('flights').audience, 'public', 'preset value kept');
  assert.equal(server.design.manifestHash, hash);
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ colour: 'red' })).status, 400);
  assert.equal((await patch({ mode: 'open' })).status, 400);
  assert.equal((await patch({ mode: 'private' }, 'tok-staff')).status, 403);
  const ok = await patch({ mode: 'private' });
  assert.equal(ok.status, 200);
  const entry = server.audit.entries().findLast((e) => e.type === 'settings_changed');
  assert.deepEqual(entry.details, {
    changed: ['mode'],
    manifestHash: ok.body.manifestHash,
    toolsChanged: false,
  });
  assert.equal(entry.actor.kind, 'owner');
});
