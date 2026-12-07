import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../../src/config.js';
import { roleFor } from '../../src/auth/roles.js';
import {
  addMember,
  changeMemberRole,
  findMember,
  removeMember,
  setDomainRules,
} from '../../src/store/team.js';
import { USERS } from '../helpers/auth.js';

const server = () => ({
  ownerUid: 'uid-owner',
  ownerEmail: 'owner@acme.example',
  system: false,
  members: new Map(),
  settings: { disabledTools: [], domainRules: [] },
});
const opts = { now: 1, by: 'uid-owner' };

test('adds members by normalised email with a role', () => {
  const s = server();
  const member = addMember(s, { email: ' Staff@ACME.example ', role: 'staff' }, opts);
  assert.equal(member.email, 'staff@acme.example');
  assert.match(member.id, /^m-[0-9a-f]{12}$/);
  assert.equal(roleFor(s, USERS['tok-staff']), 'staff');
  assert.equal(roleFor(s, USERS['tok-unverified']), null, 'unverified email never matches');
});

test('rejects bad members', () => {
  const s = server();
  addMember(s, { email: 'staff@acme.example', role: 'staff' }, opts);
  const bad = [
    [{ email: 'not-an-email', role: 'staff' }, /valid email/],
    [{ email: 'x@acme.example', role: 'owner' }, /valid email and a role/],
    [{ email: 'staff@acme.example', role: 'editor' }, /already a member/],
    [{ email: 'OWNER@acme.example', role: 'staff' }, /already own/],
    [{ email: 'x@acme.example', role: 'staff', admin: true }, /valid email/],
  ];
  for (const [body, message] of bad) assert.throws(() => addMember(s, body, opts), message);
  const full = server();
  const limits = { ...LIMITS, maxMembers: 1 };
  addMember(full, { email: 'a@acme.example', role: 'staff' }, { ...opts, limits });
  assert.throws(
    () => addMember(full, { email: 'b@acme.example', role: 'staff' }, { ...opts, limits }),
    { code: 'LIMIT_REACHED' },
  );
});

test('role changes and removal take effect immediately', () => {
  const s = server();
  const member = addMember(s, { email: 'staff@acme.example', role: 'staff' }, opts);
  changeMemberRole(s, member.id, { role: 'editor' });
  assert.equal(roleFor(s, USERS['tok-staff']), 'editor');
  assert.throws(() => changeMemberRole(s, member.id, { role: 'owner' }), /staff or editor/);
  removeMember(s, member.id);
  assert.equal(roleFor(s, USERS['tok-staff']), null);
  assert.throws(() => findMember(s, member.id), { code: 'NOT_FOUND' });
});

test('domain rules: company domains only, de-duplicated, capped', () => {
  const s = server();
  const rules = setDomainRules(s, [
    { domain: '@ACME.example', role: 'staff' },
    { domain: 'acme.example', role: 'editor' },
  ]);
  assert.deepEqual(rules, [{ domain: 'acme.example', role: 'editor' }]);
  assert.equal(roleFor(s, USERS['tok-editor']), 'editor');
  assert.equal(roleFor(s, USERS['tok-unverified']), null);
  for (const domain of ['gmail.com', 'localhost', 'a', 'acme..example', 'ex ample.com']) {
    assert.throws(() => setDomainRules(s, [{ domain, role: 'staff' }]), /domain/i, domain);
  }
  const many = Array.from({ length: 11 }, (_, i) => ({ domain: `d${i}.example`, role: 'staff' }));
  assert.throws(() => setDomainRules(s, many), /Invalid domain rules/);
  assert.deepEqual(setDomainRules(s, []), []);
});
