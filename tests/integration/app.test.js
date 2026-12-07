import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { testApp } from '../helpers/setup.js';

test('GET /healthz reports ok', async () => {
  const res = await request(testApp()).get('/healthz');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(typeof res.body.uptimeS, 'number');
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('unknown routes return a JSON 404', async () => {
  const res = await request(testApp()).get('/does-not-exist');
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: { code: 'NOT_FOUND', message: 'Route not found' } });
});

test('malformed JSON returns 400 and oversized bodies return 413', async () => {
  const app = testApp();
  const bad = await request(app)
    .post('/anything')
    .set('Content-Type', 'application/json')
    .send('{');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');

  const big = await request(app)
    .post('/anything')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ text: 'x'.repeat(1_100_000) }));
  assert.equal(big.status, 413);
  assert.equal(big.body.error.code, 'PAYLOAD_TOO_LARGE');

  const mcpBig = await request(app)
    .post('/mcp/anything')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ text: 'x'.repeat(110_000) }));
  assert.equal(mcpBig.status, 413);
});

test('security headers: strict CSP, popup-friendly COOP, no framework banner', async () => {
  const res = await request(testApp()).get('/healthz');
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self' https:\/\/www\.gstatic\.com/);
  assert.match(
    csp,
    /frame-src https:\/\/accounts\.google\.com https:\/\/agentcraft-test\.firebaseapp\.com/,
  );
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('serves the accessible home page', async () => {
  const res = await request(testApp()).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /<html lang="en">/);
  assert.match(res.text, /<main id="main"/);
  assert.match(res.text, /<a class="skip-link" href="#main">/);
  assert.equal(res.headers['cache-control'], 'no-cache');
});
