import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFor, scopeForRole } from '../../src/auth/roles.js';
import { USERS } from '../helpers/auth.js';

const server = (extra = {}) => ({
  ownerUid: 'uid-owner',
  system: false,
  members: new Map([['staff@acme.example', { role: 'staff' }]]),
  settings: { domainRules: [] },
  ...extra,
});

test('owner by uid, members by verified email only', () => {
  assert.equal(roleFor(server(), USERS['tok-owner']), 'owner');
  assert.equal(roleFor(server(), USERS['tok-staff']), 'staff');
  assert.equal(roleFor(server(), USERS['tok-unverified']), null, 'same email, unverified');
  assert.equal(roleFor(server(), USERS['tok-stranger']), null);
  assert.equal(roleFor(server(), USERS['tok-guest']), null);
  assert.equal(roleFor(server(), null), null);
  const upper = { ...USERS['tok-staff'], email: 'STAFF@ACME.EXAMPLE' };
  assert.equal(roleFor(server(), upper), 'staff');
});

test('a guest can own a server; demo servers have no people', () => {
  assert.equal(roleFor(server({ ownerUid: 'uid-guest' }), USERS['tok-guest']), 'owner');
  assert.equal(roleFor(server({ ownerUid: 'system', system: true }), { uid: 'system' }), null);
});

test('domain rules apply to verified emails; member entries win', () => {
  const ruled = server({ settings: { domainRules: [{ domain: 'acme.example', role: 'editor' }] } });
  assert.equal(roleFor(ruled, USERS['tok-editor']), 'editor');
  assert.equal(roleFor(ruled, USERS['tok-staff']), 'staff', 'explicit member role wins');
  assert.equal(roleFor(ruled, USERS['tok-unverified']), null);
  assert.equal(roleFor(ruled, USERS['tok-stranger']), null);
  const spoof = { ...USERS['tok-stranger'], email: 'eve@evil.example@acme.example.attacker' };
  assert.equal(roleFor(ruled, spoof), null);
});

test('role to scope', () => {
  assert.equal(scopeForRole('owner'), 'editor');
  assert.equal(scopeForRole('editor'), 'editor');
  assert.equal(scopeForRole('staff'), 'staff');
  assert.equal(scopeForRole(null), null);
});
