import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import {
  fetchClientMetadata,
  isMetadataDocumentUrl,
  resolveMetadataClient,
} from '../../src/oauth/cimd.js';
import { testApp, testClock } from '../helpers/setup.js';
import { createPresetServer } from '../helpers/api.js';
import { authorizeQuery, pkcePair, tokenRequest } from '../helpers/oauth.js';
import { bearer } from '../helpers/auth.js';

const DOC_URL = 'https://agent.example/oauth/client.json';
const DOC = {
  client_id: DOC_URL,
  client_name: 'Agent App',
  redirect_uris: ['https://app.example/callback'],
  token_endpoint_auth_method: 'none',
};
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const serving = (body, init = {}) => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (body instanceof Error) throw body;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
      ...init,
    });
  };
  return { fetchImpl, calls };
};

test('which client ids are metadata document URLs', () => {
  assert.ok(isMetadataDocumentUrl(DOC_URL));
  for (const value of [
    'https://agent.example/',
    'http://agent.example/c.json',
    'abc-123',
    42,
    `https://a.example/${'x'.repeat(2000)}`,
  ]) {
    assert.ok(!isMetadataDocumentUrl(value), String(value).slice(0, 40));
  }
});

test('a valid document becomes client metadata; the fetch never follows redirects', async () => {
  const { fetchImpl, calls } = serving(DOC);
  const result = await fetchClientMetadata(DOC_URL, { fetchImpl, resolveDns: publicDns });
  assert.equal(result.ok, true);
  assert.equal(result.metadata.client_name, 'Agent App');
  assert.deepEqual(result.metadata.redirect_uris, ['https://app.example/callback']);
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.timeoutMs, 5_000);
});

test('a metadata document listing extra grant types is accepted with the supported ones', async () => {
  const { fetchImpl } = serving({
    ...DOC,
    grant_types: [
      'authorization_code',
      'refresh_token',
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    ],
    response_types: ['code'],
  });
  const result = await fetchClientMetadata(DOC_URL, { fetchImpl, resolveDns: publicDns });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.metadata.grant_types, ['authorization_code', 'refresh_token']);
  const { fetchImpl: noCodes } = serving({ ...DOC, grant_types: ['client_credentials'] });
  const refused = await fetchClientMetadata(DOC_URL, { fetchImpl: noCodes, resolveDns: publicDns });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /grant_types: none of them is supported/);
});

test('bad documents are refused with a reason', async () => {
  const cases = [
    [serving({ ...DOC, client_id: 'https://other.example/c.json' }), /different client_id/],
    [serving('x'.repeat(11 * 1024), { headers: {} }), /too large/],
    [serving('{}', { headers: { 'content-length': '20000' } }), /too large/],
    [serving('', { status: 302, headers: { location: 'https://evil.example' } }), /redirects/],
    [serving('nope', { status: 404 }), /answered 404/],
    [serving(new Error('timeout')), /could not be fetched/],
    [serving('not json'), /not JSON/],
    [serving({ ...DOC, redirect_uris: ['http://evil.example/cb'] }), /invalid/],
    [serving({ ...DOC, token_endpoint_auth_method: 'private_key_jwt' }), /public apps/],
  ];
  for (const [{ fetchImpl }, reason] of cases) {
    const result = await fetchClientMetadata(DOC_URL, { fetchImpl, resolveDns: publicDns });
    assert.equal(result.ok, false);
    assert.match(result.reason, reason);
  }
  const { fetchImpl, calls } = serving(DOC);
  const internal = await fetchClientMetadata(DOC_URL, {
    fetchImpl,
    resolveDns: async () => [{ address: '10.0.0.8', family: 4 }],
  });
  assert.match(internal.reason, /private or reserved/);
  assert.equal(calls.length, 0, 'private hosts are never fetched');
});

test('documents are cached for an hour', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner');
  const server = store.get(id);
  const { fetchImpl, calls } = serving(DOC);
  const options = (now) => ({
    now,
    limits: { maxOAuthClientsPerServer: 100 },
    fetchImpl,
    resolveDns: publicDns,
  });
  const first = await resolveMetadataClient(server, DOC_URL, options(clock.now()));
  assert.equal(first.client.client_id, DOC_URL);
  assert.equal(first.client.metadataUrl, DOC_URL);
  await resolveMetadataClient(server, DOC_URL, options(clock.now() + 59 * 60_000));
  assert.equal(calls.length, 1);
  await resolveMetadataClient(server, DOC_URL, options(clock.now() + 61 * 60_000));
  assert.equal(calls.length, 2);
  assert.equal(server.oauth.clients.size, 1);
});

test('an AI app can sign in with a metadata URL as its client id', async () => {
  const store = createMemoryStore({ clock: testClock() });
  const { fetchImpl } = serving(DOC);
  const app = testApp({ store, fetchImpl, resolveDns: publicDns });
  const id = await createPresetServer(app, 'tok-owner');
  const { verifier, challenge } = pkcePair();
  const auth = await request(app)
    .get(`/oauth/${id}/authorize`)
    .query(authorizeQuery({ clientId: DOC_URL, challenge }));
  assert.equal(auth.status, 302);
  const reqId = new URL(auth.headers.location, 'http://x').searchParams.get('request');
  const info = await request(app).get(`/oauth/${id}/requests/${reqId}`);
  assert.equal(info.body.clientName, 'Agent App');
  assert.equal(info.body.clientHost, 'agent.example');
  const decision = await request(app)
    .post(`/oauth/${id}/requests/${reqId}/decision`)
    .set('Authorization', bearer('tok-owner'))
    .send({ approve: true });
  const code = new URL(decision.body.redirect).searchParams.get('code');
  const token = await tokenRequest(app, id, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: 'https://app.example/callback',
    client_id: DOC_URL,
    code_verifier: verifier,
  });
  assert.equal(token.status, 200);
  assert.match(token.body.access_token, /^aat_/);

  const failing = testApp({
    store,
    fetchImpl: serving('nope', { status: 500 }).fetchImpl,
    resolveDns: publicDns,
  });
  const bad = await request(failing)
    .get(`/oauth/${id}/authorize`)
    .query(authorizeQuery({ clientId: 'https://broken.example/client.json', challenge }));
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.location, undefined);
  assert.match(bad.text, /answered 500/);
});
