import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

test('owner sees team and key events in a valid chain, newest first', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  const added = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const key = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'cli', scope: 'staff' });
  await as(app, 'tok-owner')
    .patch(`/api/servers/${id}/members/${added.body.member.id}`)
    .send({ role: 'editor' });
  await as(app, 'tok-owner').delete(`/api/servers/${id}/keys/${key.body.key.id}`);
  await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${added.body.member.id}`);

  const res = await as(app, 'tok-owner').get(`/api/servers/${id}/audit`);
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.entries.map((e) => e.type),
    [
      'member_removed',
      'key_revoked',
      'member_role_changed',
      'key_created',
      'member_added',
      'server_created',
    ],
  );
  assert.deepEqual(res.body.chain, { valid: true, brokenAt: null });
  assert.equal(res.body.total, 6);
  const created = res.body.entries.find((e) => e.type === 'key_created');
  assert.deepEqual(created.actor, { kind: 'member', label: 'staff@acme.example' });
  assert.equal(JSON.stringify(res.body).includes(key.body.secret), false, 'no secrets in the log');
  const limited = await as(app, 'tok-owner').get(`/api/servers/${id}/audit?limit=2`);
  assert.equal(limited.body.entries.length, 2);
  const bad = await as(app, 'tok-owner').get(`/api/servers/${id}/audit?limit=0`);
  assert.equal(bad.status, 400);
});

test('only the owner reads the audit log; tampering shows in the response', async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  assert.equal((await as(app, 'tok-staff').get(`/api/servers/${id}/audit`)).status, 403);
  assert.equal((await as(app, 'tok-stranger').get(`/api/servers/${id}/audit`)).status, 404);
  store.get(id).audit.entries()[1].details.role = 'editor';
  const res = await as(app, 'tok-owner').get(`/api/servers/${id}/audit`);
  assert.deepEqual(res.body.chain, { valid: false, brokenAt: 1 });
});
