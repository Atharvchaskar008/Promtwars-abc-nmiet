import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { connectWithOAuth } from '../helpers/oauth.js';

const setup = async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  for (const [email, role] of [
    ['staff@acme.example', 'staff'],
    ['editor@acme.example', 'editor'],
  ]) {
    await as(app, 'tok-owner').post(`/api/servers/${id}/members`).send({ email, role });
  }
  const owner = await connectWithOAuth(app, id, { token: 'tok-owner' });
  const staff = await connectWithOAuth(app, id, { token: 'tok-staff' });
  return { store, app, id, owner, staff };
};
const mcp = (app, id, token) =>
  request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
    .set('Mcp-Protocol-Version', '2025-06-18')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

test('the owner sees every connection; members see only their own', async () => {
  const { app, id } = await setup();
  const all = await as(app, 'tok-owner').get(`/api/servers/${id}/connections`);
  assert.equal(all.status, 200);
  assert.deepEqual(
    all.body.connections.map((c) => [c.holder, c.scopes.join(' ')]),
    [
      ['staff@acme.example', 'agentcraft.read'],
      ['owner', 'agentcraft.read agentcraft.write'],
    ],
  );
  assert.ok(!JSON.stringify(all.body).match(/aat_|art_/), 'no tokens in the list');
  const mine = await as(app, 'tok-staff').get(`/api/servers/${id}/connections`);
  assert.deepEqual(
    mine.body.connections.map((c) => c.holder),
    ['staff@acme.example'],
  );
  const none = await as(app, 'tok-editor').get(`/api/servers/${id}/connections`);
  assert.deepEqual(none.body.connections, []);
  assert.equal((await as(app, 'tok-stranger').get(`/api/servers/${id}/connections`)).status, 404);
});

test('disconnecting ends the app’s access at once and is audited', async () => {
  const { store, app, id, owner, staff } = await setup();
  const list = await as(app, 'tok-owner').get(`/api/servers/${id}/connections`);
  const [staffGrant, ownerGrant] = list.body.connections;
  const editorTry = await as(app, 'tok-editor').delete(
    `/api/servers/${id}/connections/${staffGrant.id}`,
  );
  assert.equal(editorTry.status, 404, 'members cannot disconnect someone else');
  assert.equal(
    (await as(app, 'tok-staff').delete(`/api/servers/${id}/connections/${staffGrant.id}`)).status,
    204,
  );
  assert.equal((await mcp(app, id, staff.tokens.access_token)).status, 401);
  assert.equal((await mcp(app, id, owner.tokens.access_token)).status, 200);
  assert.equal(
    (await as(app, 'tok-owner').delete(`/api/servers/${id}/connections/${ownerGrant.id}`)).status,
    204,
  );
  assert.equal((await mcp(app, id, owner.tokens.access_token)).status, 401);
  assert.equal(
    (await as(app, 'tok-owner').delete(`/api/servers/${id}/connections/${ownerGrant.id}`)).status,
    404,
    'already disconnected',
  );
  const after = await as(app, 'tok-owner').get(`/api/servers/${id}/connections`);
  assert.ok(after.body.connections.every((c) => c.revokedAt === '2026-12-07T06:30:00.000Z'));
  const events = store
    .get(id)
    .audit.entries()
    .filter((e) => e.type === 'oauth_grant_revoked');
  assert.deepEqual(
    events.map((e) => e.details.by),
    ['staff', 'owner'],
  );
  assert.deepEqual(store.get(id).audit.verify(), { valid: true, brokenAt: null });
});
