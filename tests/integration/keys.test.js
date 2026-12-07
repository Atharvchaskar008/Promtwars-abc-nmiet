import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

const setup = async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  const member = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  return { app, id, memberId: member.body.member.id };
};

test('a key secret is shown once, never listed', async () => {
  const { app, id } = await setup();
  const res = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'Gemini CLI', scope: 'editor' });
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.body.secret, /^ack_[A-Za-z0-9_-]{43}$/);
  assert.match(res.body.notice, /will not be shown again/);
  const list = await as(app, 'tok-owner').get(`/api/servers/${id}/keys`);
  assert.equal(list.body.keys.length, 1);
  assert.equal(JSON.stringify(list.body).includes(res.body.secret), false);
  assert.equal(list.body.keys[0].expiresAt, '2027-03-07T06:30:00.000Z', '90 days by default');
});

test('members create their own keys within their role and see only those', async () => {
  const { app, id } = await setup();
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'owner', scope: 'editor' });
  const tooHigh = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'mine', scope: 'editor' });
  assert.equal(tooHigh.status, 400);
  const mine = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'mine', scope: 'staff' });
  assert.equal(mine.status, 201);
  assert.equal(mine.body.key.holder, 'staff@acme.example');
  const staffList = await as(app, 'tok-staff').get(`/api/servers/${id}/keys`);
  assert.deepEqual(
    staffList.body.keys.map((k) => k.label),
    ['mine'],
  );
  const ownerList = await as(app, 'tok-owner').get(`/api/servers/${id}/keys`);
  assert.equal(ownerList.body.keys.length, 2);
  const ownerKey = ownerList.body.keys.find((k) => k.label === 'owner');
  const steal = await as(app, 'tok-staff').delete(`/api/servers/${id}/keys/${ownerKey.id}`);
  assert.equal(steal.status, 404);
  const stranger = await as(app, 'tok-stranger').get(`/api/servers/${id}/keys`);
  assert.equal(stranger.status, 404);
});

test('the owner revokes any key; removing a member revokes theirs', async () => {
  const { app, id, memberId } = await setup();
  const a = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'a', scope: 'staff' });
  const b = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'b', scope: 'staff' });
  const revoked = await as(app, 'tok-owner').delete(`/api/servers/${id}/keys/${a.body.key.id}`);
  assert.equal(revoked.status, 204);
  await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${memberId}`);
  const list = await as(app, 'tok-owner').get(`/api/servers/${id}/keys`);
  const byId = new Map(list.body.keys.map((k) => [k.id, k]));
  assert.equal(byId.get(a.body.key.id).revokedAt, '2026-12-07T06:30:00.000Z');
  assert.equal(byId.get(b.body.key.id).revokedAt, '2026-12-07T06:30:00.000Z');
  const unknown = await as(app, 'tok-owner').delete(`/api/servers/${id}/keys/k-000000000000`);
  assert.equal(unknown.status, 404);
});
