import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { createLimiter, keyByCredential, keyByIp, keyByUser } from '../../src/access/ratelimit.js';
import { RATE_LIMITS } from '../../src/config.js';
import { errorHandler } from '../../src/errors.js';
import { silentLogger } from '../../src/logger.js';
import { testApp, testConfig } from '../helpers/setup.js';
import { bearer } from '../helpers/auth.js';

const lowLimits = (overrides) =>
  testApp({ config: { ...testConfig(), rateLimits: { ...RATE_LIMITS, ...overrides } } });
const minute = (limit) => ({ windowMs: 60_000, limit });

test('signed-in routes are limited per person, with Retry-After', async () => {
  const app = lowLimits({ api: minute(2) });
  const me = (token) => request(app).get('/api/me').set('Authorization', bearer(token));
  assert.equal((await me('tok-owner')).status, 200);
  assert.equal((await me('tok-owner')).status, 200);
  const limited = await me('tok-owner');
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(limited.headers['retry-after']) > 0);
  assert.match(limited.headers.ratelimit, /r=0/);
  assert.equal((await me('tok-staff')).status, 200, 'another person has their own budget');
});

test('all /api routes are limited per address', async () => {
  const app = lowLimits({ publicApi: minute(2) });
  const get = (ip) => request(app).get('/api/presets').set('X-Forwarded-For', ip);
  assert.equal((await get('203.0.113.7')).status, 200);
  assert.equal((await get('203.0.113.7')).status, 200);
  assert.equal((await get('203.0.113.7')).status, 429);
  assert.equal((await get('198.51.100.9')).status, 200, 'another address is not affected');
  assert.equal((await request(app).get('/healthz')).status, 200, 'health is never limited');
});

test('key generators prefer the person or credential over the address', () => {
  const req = { ip: '2001:db8:abcd:12:1:2:3:4' };
  assert.equal(keyByIp(req), keyByIp({ ip: '2001:db8:abcd:12:ffff::1' }), 'IPv6 /56 grouped');
  assert.match(keyByIp({ ip: '203.0.113.7' }), /^ip:203\.0\.113\.7$/);
  assert.equal(keyByIp({}), 'ip:');
  assert.equal(keyByUser({ ...req, user: { uid: 'u1' } }), 'uid:u1');
  assert.equal(keyByUser(req), keyByIp(req));
  assert.equal(keyByCredential({ ...req, credential: { id: 'k-1' } }), 'cred:k-1');
  assert.equal(keyByCredential(req), keyByIp(req));
});

test('MCP and OAuth limiters answer in their own formats', async () => {
  const app = express();
  app.post('/mcp', createLimiter(minute(1), { format: 'mcp' }), (_req, res) =>
    res.json({ ok: true }),
  );
  app.post('/token', createLimiter(minute(1), { format: 'oauth' }), (_req, res) =>
    res.json({ ok: true }),
  );
  app.use(errorHandler(silentLogger));
  await request(app).post('/mcp');
  const rpc = await request(app).post('/mcp');
  assert.equal(rpc.status, 429);
  assert.deepEqual(rpc.body.error.code, -32000);
  assert.equal(rpc.body.jsonrpc, '2.0');
  await request(app).post('/token');
  const oauth = await request(app).post('/token');
  assert.equal(oauth.status, 429);
  assert.equal(oauth.body.error, 'slow_down');
});
