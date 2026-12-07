import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oauthScopeString, requestedScope } from '../../src/oauth/scope.js';

test('requested OAuth scopes map to the highest MCP scope asked for', () => {
  assert.equal(requestedScope(undefined), 'editor', 'no scope: whatever the role allows');
  assert.equal(requestedScope(''), 'editor');
  assert.equal(requestedScope('agentcraft.read'), 'staff');
  assert.equal(requestedScope('agentcraft.read agentcraft.write'), 'editor');
  assert.equal(requestedScope('openid offline_access'), 'editor', 'unknown scopes are ignored');
  assert.equal(requestedScope('agentcraft.read offline_access'), 'staff');
  for (const bad of [
    'agentcraft.read  agentcraft.write',
    ' agentcraft.read',
    'a"b',
    'x'.repeat(501),
    42,
    ['a'],
  ]) {
    assert.equal(requestedScope(bad), null, String(bad).slice(0, 20));
  }
  assert.equal(oauthScopeString('staff'), 'agentcraft.read');
  assert.equal(oauthScopeString('editor'), 'agentcraft.read agentcraft.write');
});
