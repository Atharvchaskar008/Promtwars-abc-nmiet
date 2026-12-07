import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { silentLogger } from '../../src/logger.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';
import { bearer } from '../helpers/auth.js';

test('GET /api/config serves the Firebase web config from env', async () => {
  const res = await request(testApp()).get('/api/config');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    firebase: {
      apiKey: 'test-browser-key',
      authDomain: 'agentcraft-test.firebaseapp.com',
      projectId: 'agentcraft-test',
      appId: '1:000000000000:web:test',
    },
    publicBaseUrl: 'http://localhost:8080',
  });
  assert.equal(res.headers['access-control-allow-origin'], undefined, 'CORS stays closed');
});

test('without Firebase env the API runs and sign-in routes return 503', async () => {
  const app = createApp({
    config: testConfig({ FIREBASE_PROJECT_ID: '' }),
    logger: silentLogger,
    clock: testClock(),
  });
  const config = await request(app).get('/api/config');
  assert.equal(config.body.firebase, null);
  const me = await request(app).get('/api/me').set('Authorization', bearer('tok-owner'));
  assert.equal(me.status, 503);
  assert.equal(me.body.error.code, 'AUTH_NOT_CONFIGURED');
});

test('GET /api/me needs a valid sign-in', async () => {
  const app = testApp();
  const none = await request(app).get('/api/me');
  assert.equal(none.status, 401);
  assert.equal(none.body.error.code, 'UNAUTHORIZED');
  const bad = await request(app).get('/api/me').set('Authorization', bearer('tok-forged'));
  assert.equal(bad.status, 401);
});

test('GET /api/me returns the identity and limits', async () => {
  const app = testApp();
  const owner = await request(app).get('/api/me').set('Authorization', bearer('tok-owner'));
  assert.equal(owner.status, 200);
  assert.equal(owner.headers['cache-control'], 'no-store');
  assert.equal(owner.body.user.email, 'owner@acme.example');
  assert.deepEqual(owner.body.limits, { servers: 5, serversOwned: 0, canBeMember: true });
  const guest = await request(app).get('/api/me').set('Authorization', bearer('tok-guest'));
  assert.deepEqual(guest.body.limits, { servers: 2, serversOwned: 0, canBeMember: false });
  const unverified = await request(app)
    .get('/api/me')
    .set('Authorization', bearer('tok-unverified'));
  assert.equal(unverified.body.limits.canBeMember, false);
});
