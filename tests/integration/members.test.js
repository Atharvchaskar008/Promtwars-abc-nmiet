import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';

test('owner adds a member, who then sees the server with that role', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  const before = await as(app, 'tok-staff').get(`/api/servers/${id}`);
  assert.equal(before.status, 404);

  const added = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  assert.equal(added.status, 201);
  assert.deepEqual(Object.keys(added.body.member), ['id', 'email', 'role', 'addedAt']);

  const staff = await as(app, 'tok-staff').get(`/api/servers/${id}`);
  assert.equal(staff.status, 200);
  assert.equal(staff.body.blueprint.scope, 'staff');
  const unverified = await as(app, 'tok-unverified').get(`/api/servers/${id}`);
  assert.equal(unverified.status, 404, 'an unverified sign-in with the same email is not a member');

  const list = await as(app, 'tok-owner').get(`/api/servers/${id}/members`);
  assert.equal(list.body.members.length, 1);
  assert.deepEqual(list.body.domainRules, []);
});

test('owner changes a role and removes a member', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  const { body } = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const memberId = body.member.id;
  const changed = await as(app, 'tok-owner')
    .patch(`/api/servers/${id}/members/${memberId}`)
    .send({ role: 'editor' });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.member.role, 'editor');
  assert.equal(
    (await as(app, 'tok-staff').get(`/api/servers/${id}`)).body.blueprint.scope,
    'editor',
  );

  const removed = await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${memberId}`);
  assert.equal(removed.status, 204);
  assert.equal((await as(app, 'tok-staff').get(`/api/servers/${id}`)).status, 404);
  const again = await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${memberId}`);
  assert.equal(again.status, 404);
});

test('only the owner manages members', async () => {
  const app = testApp();
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'editor' });
  const memberList = await as(app, 'tok-staff').get(`/api/servers/${id}/members`);
  assert.equal(memberList.status, 403);
  const memberAdd = await as(app, 'tok-staff')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'friend@acme.example', role: 'editor' });
  assert.equal(memberAdd.status, 403);
  const stranger = await as(app, 'tok-stranger').get(`/api/servers/${id}/members`);
  assert.equal(stranger.status, 404);
  const bad = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'nope', role: 'staff' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
});
