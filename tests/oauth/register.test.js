import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { parseRegistration } from '../../src/oauth/register.js';
import { addClient } from '../../src/oauth/store.js';
import { RATE_LIMITS } from '../../src/config.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';
import { createPresetServer } from '../helpers/api.js';

const setup = async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  return {
    store,
    app,
    id,
    register: (body) => request(app).post(`/oauth/${id}/register`).send(body),
  };
};

test('registers a public client and returns its metadata once', async () => {
  const { store, id, register } = await setup();
  const res = await register({
    redirect_uris: ['http://127.0.0.1:33418/', 'http://127.0.0.1:33418/'],
    client_name: '  VS\u0000 Code \n',
    token_endpoint_auth_method: 'client_secret_post',
    logo_uri: 'https://ignored.example/logo.png',
  });
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.match(res.body.client_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(res.body, {
    client_id: res.body.client_id,
    client_id_issued_at: Math.floor(Date.parse('2026-12-07T06:30:00Z') / 1000),
    client_name: 'VS Code',
    redirect_uris: ['http://127.0.0.1:33418/'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  assert.equal(store.get(id).oauth.clients.size, 1);
});

test('grant and response types the server does not offer are dropped, not refused', async () => {
  const { register } = await setup();
  const res = await register({
    redirect_uris: ['https://a.example/cb'],
    client_name: 'Hosted AI app',
    grant_types: [
      'authorization_code',
      'refresh_token',
      'client_credentials',
      'authorization_code',
    ],
    response_types: ['code', 'token'],
    token_endpoint_auth_method: 'none',
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual(res.body.grant_types, ['authorization_code', 'refresh_token']);
  assert.deepEqual(res.body.response_types, ['code']);
});

test('bad registrations get OAuth errors', async () => {
  const { register } = await setup();
  const cases = [
    [{}, 'invalid_redirect_uri'],
    [{ redirect_uris: [] }, 'invalid_redirect_uri'],
    [{ redirect_uris: Array(6).fill('https://a.example/cb') }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['http://app.example/cb'] }, 'invalid_redirect_uri'],
    [
      { redirect_uris: ['https://a.example/cb'], grant_types: ['client_credentials'] },
      'invalid_client_metadata',
    ],
    [
      { redirect_uris: ['https://a.example/cb'], response_types: ['token'] },
      'invalid_client_metadata',
    ],
  ];
  for (const [body, error] of cases) {
    const res = await register(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, error, JSON.stringify(body));
    assert.ok(res.body.error_description.length > 0);
  }
  const unknown = await request((await setup()).app)
    .post('/oauth/s-00000000000000000000/register')
    .send({ redirect_uris: ['https://a.example/cb'] });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'invalid_request');
});

test('a full server drops its oldest unused registration, never one with a live grant', () => {
  const server = { oauth: { clients: new Map(), grants: new Map() } };
  const limits = { maxOAuthClientsPerServer: 2 };
  const meta = parseRegistration({ redirect_uris: ['https://a.example/cb'] }).metadata;
  const first = addClient(server, meta, { now: 1, limits });
  const second = addClient(server, meta, { now: 2, limits });
  server.oauth.grants.set('g1', { clientId: first.client_id, revokedAt: null });
  const third = addClient(server, meta, { now: 3, limits });
  assert.deepEqual([...server.oauth.clients.keys()], [first.client_id, third.client_id]);
  assert.ok(!server.oauth.clients.has(second.client_id));
  server.oauth.grants.set('g3', { clientId: third.client_id, revokedAt: null });
  assert.equal(addClient(server, meta, { now: 4, limits }), null, 'all slots in use');
});

test('registration is rate limited per address', async () => {
  const store = createMemoryStore({ clock: testClock() });
  const rateLimits = { ...RATE_LIMITS, oauthRegister: { windowMs: 60_000, limit: 1 } };
  const app = testApp({ store, config: { ...testConfig(), rateLimits } });
  const id = await createPresetServer(app, 'tok-owner');
  const body = { redirect_uris: ['https://a.example/cb'] };
  assert.equal((await request(app).post(`/oauth/${id}/register`).send(body)).status, 201);
  const limited = await request(app).post(`/oauth/${id}/register`).send(body);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error, 'slow_down');
});
