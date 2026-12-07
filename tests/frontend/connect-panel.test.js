import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedKeyScopes, parseDomainRulesText } from '../../public/js/lib/connect-panel.js';
import { formatAuditSummary } from '../../public/js/lib/manage-drawer.js';

test('allowedKeyScopes caps choices to the signed-in role', () => {
  assert.deepEqual(
    allowedKeyScopes('owner').map((s) => s.value),
    ['public', 'staff', 'editor'],
  );
  assert.deepEqual(
    allowedKeyScopes('editor').map((s) => s.value),
    ['public', 'staff', 'editor'],
  );
  assert.deepEqual(
    allowedKeyScopes('staff').map((s) => s.value),
    ['public', 'staff'],
  );
});

test('parseDomainRulesText deduplicates and normalizes domain inputs', () => {
  assert.deepEqual(parseDomainRulesText(' @Acme.IN, store.example\nacme.in ', 'editor'), [
    { domain: 'acme.in', role: 'editor' },
    { domain: 'store.example', role: 'editor' },
  ]);
  assert.deepEqual(parseDomainRulesText('', 'owner'), []);
});

test('formatAuditSummary surfaces hash-chain status cleanly', () => {
  assert.equal(
    formatAuditSummary({ valid: true, brokenAt: null }, 12, 12),
    'Hash chain verified intact · 12 retained of 12 total events',
  );
  assert.equal(
    formatAuditSummary({ valid: false, brokenAt: 3 }, 5, 10),
    'Hash chain break at entry 3 · 5 retained of 10 total events',
  );
});
