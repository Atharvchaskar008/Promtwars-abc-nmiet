import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redirectMatches, redirectUriProblem } from '../../src/oauth/redirect-uri.js';

test('accepted redirect URIs', () => {
  for (const uri of [
    'https://app.example/oauth/callback',
    'https://vscode.dev/redirect?x=1',
    'http://localhost:7777/oauth/callback',
    'http://127.0.0.1:33418/',
    'http://[::1]/cb',
    'com.example.app:/callback',
    'io.agent.desktop://oauth',
  ]) {
    assert.equal(redirectUriProblem(uri), null, uri);
  }
});

test('refused redirect URIs, each with a reason', () => {
  const cases = {
    'http://app.example/cb': /only on localhost/,
    'http://localhost.evil.example/cb': /only on localhost/,
    'http://192.168.1.10/cb': /only on localhost/,
    'https://app.example/cb#frag': /fragment/,
    'https://user:pass@app.example/cb': /credentials/,
    'javascript:alert(1)': /javascript:/,
    'data:text/html,hi': /data:/,
    'file:///etc/passwd': /file:/,
    'myapp:/callback': /reverse-domain/,
    'ftp://files.example/': /reverse-domain/,
    '/relative/path': /absolute/,
    'not a url': /absolute/,
    '': /non-empty/,
    [`https://app.example/${'a'.repeat(2000)}`]: /2,000/,
  };
  for (const [uri, reason] of Object.entries(cases)) {
    assert.match(redirectUriProblem(uri) ?? 'accepted', reason, uri);
  }
  assert.match(redirectUriProblem(42), /non-empty string/);
});

test('matching is exact, except the port of an http loopback redirect', () => {
  const loop = 'http://127.0.0.1:5000/callback';
  assert.ok(redirectMatches(loop, loop));
  assert.ok(redirectMatches(loop, 'http://127.0.0.1:61234/callback'));
  assert.ok(redirectMatches('http://localhost/cb', 'http://localhost:9000/cb'));
  assert.ok(!redirectMatches(loop, 'http://127.0.0.1:61234/callback2'));
  assert.ok(!redirectMatches(loop, 'http://127.0.0.1:61234/callback?x=1'));
  assert.ok(!redirectMatches(loop, 'http://localhost:5000/callback'), 'host must match');
  assert.ok(!redirectMatches(loop, 'http://127.0.0.1:5000/callback#x'), 'no fragments');
  const web = 'https://app.example/cb';
  assert.ok(redirectMatches(web, web));
  assert.ok(!redirectMatches(web, 'https://app.example:8443/cb'), 'https ports never vary');
  assert.ok(!redirectMatches(web, 'https://app.example/cb/'));
  assert.ok(!redirectMatches(web, 'https://APP.example/cb'), 'string match, no normalising');
});
