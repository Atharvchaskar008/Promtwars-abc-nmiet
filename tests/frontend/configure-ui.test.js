import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyConfigureProposal,
  checkInstruction,
  hasConfigureChanges,
} from '../../public/js/lib/configure-ui.js';

test('checkInstruction enforces 3 to 500 characters', () => {
  assert.equal(checkInstruction('ab').ok, false);
  assert.equal(checkInstruction('x'.repeat(501)).ok, false);
  assert.equal(checkInstruction('  hide phone  ').ok, true);
  assert.equal(checkInstruction('  hide phone  ').text, 'hide phone');
});

test('hasConfigureChanges detects empty vs actionable proposals', () => {
  assert.equal(hasConfigureChanges(null), false);
  assert.equal(hasConfigureChanges({ settings: {}, members: [] }), false);
  assert.equal(hasConfigureChanges({ settings: { mode: 'public' }, members: [] }), true);
  assert.equal(
    hasConfigureChanges({ settings: {}, members: [{ email: 'ravi@acme.in', role: 'editor' }] }),
    true,
  );
});

test('applyConfigureProposal runs PATCH /settings then POST /members and gathers warnings', async () => {
  const calls = [];
  const fakeApi = async (path, opts) => {
    calls.push([path, opts]);
    if (path.endsWith('/settings')) {
      return { warnings: ['Public mode warning'] };
    }
    return { member: opts.body };
  };

  const result = await applyConfigureProposal(fakeApi, 'srv-1', {
    settings: { mode: 'public' },
    members: [{ email: 'ravi@acme.in', role: 'editor' }],
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '/api/servers/srv-1/settings');
  assert.equal(calls[0][1].method, 'PATCH');
  assert.equal(calls[1][0], '/api/servers/srv-1/members');
  assert.equal(calls[1][1].method, 'POST');
  assert.deepEqual(result.warnings, ['Public mode warning']);
  assert.equal(result.appliedMembers, 1);
});
