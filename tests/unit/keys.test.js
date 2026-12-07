import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KEY_PATTERN,
  createKey,
  keyView,
  revokeKey,
  revokeMemberKeys,
  verifyKey,
  visibleKeys,
} from '../../src/access/keys.js';
import { hashSecret, newSecret, sameHash } from '../../src/access/secrets.js';
import { LIMITS } from '../../src/config.js';
import { addMember, changeMemberRole } from '../../src/store/team.js';
import { USERS } from '../helpers/auth.js';

const pepper = 'unit-test-pepper-unit-test-pepper';
const DAY = 86_400_000;
const server = (id = 's-a') => ({
  id,
  ownerUid: 'uid-owner',
  ownerEmail: 'owner@acme.example',
  system: false,
  members: new Map(),
  keys: new Map(),
  settings: { disabledTools: [], domainRules: [] },
});
const opts = (now = 1_000) => ({ pepper, now });

test('secrets are random, prefixed and stored only as an HMAC', () => {
  const a = newSecret('ack');
  assert.match(a, KEY_PATTERN);
  assert.notEqual(a, newSecret('ack'));
  assert.ok(sameHash(hashSecret(pepper, a), hashSecret(pepper, a)));
  assert.ok(!sameHash(hashSecret(pepper, a), hashSecret('other-pepper', a)));
  assert.ok(!sameHash(Buffer.alloc(32), Buffer.alloc(16)));
  const s = server();
  const { key, secret } = createKey(
    s,
    USERS['tok-owner'],
    { label: 'CLI', scope: 'editor' },
    opts(),
  );
  assert.equal(JSON.stringify(keyView(key)).includes(secret), false);
  assert.equal('hash' in keyView(key), false);
  assert.equal(keyView(key).hint, `${secret.slice(0, 8)}…`);
  assert.equal(keyView(key).holder, 'owner');
});

test('a key works on its own server only, until revoked or expired', () => {
  const s = server();
  const { key, secret } = createKey(
    s,
    USERS['tok-owner'],
    { label: 'CLI', scope: 'staff', expiresInDays: 1 },
    opts(),
  );
  const ok = verifyKey(s, secret, opts(2_000));
  assert.deepEqual([ok.scope, ok.role], ['staff', 'owner']);
  assert.equal(key.lastUsedAt, 2_000);
  const other = server('s-b');
  other.keys.set(key.id, key);
  assert.equal(verifyKey(other, secret, opts()), null, 'audience mismatch');
  assert.equal(verifyKey(s, `${secret.slice(0, -1)}x`, opts()), null);
  assert.equal(verifyKey(s, 'ack_short', opts()), null);
  assert.equal(verifyKey(s, 42, opts()), null);
  assert.equal(verifyKey(s, secret, opts(1_000 + DAY + 1)), null, 'expired');
  revokeKey(s, key.id, { user: USERS['tok-owner'], role: 'owner', now: 3_000 });
  assert.equal(verifyKey(s, secret, opts()), null, 'revoked');
});

test('scope follows the holder’s current role', () => {
  const s = server();
  const member = addMember(s, { email: 'staff@acme.example', role: 'editor' }, { now: 1, by: 'o' });
  const { secret } = createKey(
    s,
    USERS['tok-staff'],
    { label: 'VS Code', scope: 'editor' },
    opts(),
  );
  assert.equal(verifyKey(s, secret, opts()).scope, 'editor');
  changeMemberRole(s, member.id, { role: 'staff' });
  assert.equal(verifyKey(s, secret, opts()).scope, 'staff', 'lowered role caps the key');
  s.members.delete('staff@acme.example');
  assert.equal(verifyKey(s, secret, opts()), null, 'role gone');
});

test('people create keys only for themselves, up to their role', () => {
  const s = server();
  addMember(s, { email: 'staff@acme.example', role: 'staff' }, { now: 1, by: 'o' });
  assert.throws(
    () => createKey(s, USERS['tok-staff'], { label: 'x', scope: 'editor' }, opts()),
    /up to "staff"/,
  );
  assert.throws(
    () => createKey(s, USERS['tok-stranger'], { label: 'x', scope: 'public' }, opts()),
    { code: 'NOT_FOUND' },
  );
  assert.throws(
    () => createKey(s, USERS['tok-owner'], { label: ' ', scope: 'staff' }, opts()),
    /label/,
  );
  const full = server();
  const limits = { ...LIMITS, maxKeysPerServer: 1 };
  createKey(full, USERS['tok-owner'], { label: 'a', scope: 'staff' }, { ...opts(), limits });
  assert.throws(
    () =>
      createKey(full, USERS['tok-owner'], { label: 'b', scope: 'staff' }, { ...opts(), limits }),
    { code: 'LIMIT_REACHED' },
  );
});

test('members see and revoke only their own keys; removal revokes them', () => {
  const s = server();
  addMember(s, { email: 'staff@acme.example', role: 'staff' }, { now: 1, by: 'o' });
  const own = createKey(s, USERS['tok-staff'], { label: 'mine', scope: 'staff' }, opts()).key;
  const owners = createKey(s, USERS['tok-owner'], { label: 'boss', scope: 'editor' }, opts()).key;
  assert.deepEqual(
    visibleKeys(s, USERS['tok-staff'], 'staff').map((k) => k.id),
    [own.id],
  );
  assert.equal(visibleKeys(s, USERS['tok-owner'], 'owner').length, 2);
  assert.throws(
    () => revokeKey(s, owners.id, { user: USERS['tok-staff'], role: 'staff', now: 5 }),
    { code: 'NOT_FOUND' },
  );
  assert.equal(revokeMemberKeys(s, 'staff@acme.example', 9), 1);
  assert.equal(own.revokedAt, 9);
  assert.equal(owners.revokedAt, null);
  assert.equal(revokeMemberKeys(s, 'staff@acme.example', 10), 0);
});
