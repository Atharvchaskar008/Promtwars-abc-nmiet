import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEAMS, serverSlug } from '../../src/publish/names.js';

test('server slugs are short, lowercase and start with a letter', () => {
  assert.equal(serverSlug('Glow & Co.'), 'glow-co');
  assert.equal(serverSlug('123 Café Ltd'), 'cafe-ltd');
  assert.equal(serverSlug('!!!'), 'business-data');
  const long = serverSlug('Very '.repeat(30));
  assert.ok(long.length <= 64 && !long.endsWith('-'));
  assert.match(serverSlug('Pune Bakeries Assistant'), /^[a-z][a-z0-9-]{0,63}$/);
});

test('every planner goal has a team name', () => {
  for (const goal of ['sales', 'marketing', 'customers', 'finance', 'operations', 'support']) {
    assert.equal(typeof TEAMS[goal], 'string', goal);
  }
});
