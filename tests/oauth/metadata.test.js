import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { authorizationServerMetadata, oauthUrls } from '../../src/oauth/metadata.js';
import { testApp, testClock } from '../helpers/setup.js';
import { createPresetServer } from '../helpers/api.js';

const BASE = 'http://localhost:8080';
const setup = async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  return { app, id };
};

test('the 401 challenge leads to protected resource metadata for that server', async () => {
  const { app, id } = await setup();
  const challenge = (await request(app).post(`/mcp/${id}`).send({})).headers['www-authenticate'];
  const url = new URL(/resource_metadata="([^"]+)"/.exec(challenge)[1]);
  assert.equal(url.origin, BASE);
  const res = await request(app).get(url.pathname).set('Origin', 'https://app.example');
  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.deepEqual(res.body, {
    resource: `${BASE}/mcp/${id}`,
    authorization_servers: [`${BASE}/oauth/${id}`],
    scopes_supported: ['agentcraft.read', 'agentcraft.write'],
    bearer_methods_supported: ['header'],
    resource_name: 'SkyRoute Airways',
  });
});

test('authorization server metadata is identical at all four discovery paths', async () => {
  const { app, id } = await setup();
  const paths = [
    `/.well-known/oauth-authorization-server/oauth/${id}`,
    `/.well-known/openid-configuration/oauth/${id}`,
    `/oauth/${id}/.well-known/oauth-authorization-server`,
    `/oauth/${id}/.well-known/openid-configuration`,
  ];
  const bodies = await Promise.all(paths.map((p) => request(app).get(p)));
  for (const res of bodies) {
    assert.equal(res.status, 200);
    assert.equal(res.headers['access-control-allow-origin'], '*');
    assert.deepEqual(res.body, bodies[0].body);
  }
  const meta = bodies[0].body;
  const urls = oauthUrls(BASE, id);
  assert.equal(meta.issuer, urls.issuer);
  assert.equal(meta.authorization_endpoint, `${urls.issuer}/authorize`);
  assert.equal(meta.token_endpoint, `${urls.issuer}/token`);
  assert.equal(meta.registration_endpoint, `${urls.issuer}/register`);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
  assert.equal(meta.authorization_response_iss_parameter_supported, true);
  assert.equal(meta.client_id_metadata_document_supported, undefined);
});

test('discovery answers preflight; unknown servers are 404; Host is never trusted', async () => {
  const { app, id } = await setup();
  const preflight = await request(app)
    .options(`/.well-known/oauth-protected-resource/mcp/${id}`)
    .set('Origin', 'https://app.example')
    .set('Access-Control-Request-Method', 'GET');
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers['access-control-allow-headers'], /Mcp-Protocol-Version/);
  for (const path of [
    '/.well-known/oauth-protected-resource/mcp/s-00000000000000000000',
    '/.well-known/oauth-authorization-server/oauth/NOT_AN_ID',
  ]) {
    assert.equal((await request(app).get(path)).status, 404);
  }
  const spoofed = await request(app)
    .get(`/.well-known/oauth-protected-resource/mcp/${id}`)
    .set('Host', 'evil.example')
    .set('X-Forwarded-Host', 'evil.example');
  assert.equal(spoofed.body.resource, `${BASE}/mcp/${id}`);
});

test('the metadata flag for client metadata documents is opt-in', () => {
  const meta = authorizationServerMetadata({ id: 'x-1' }, BASE, { clientMetadataDocuments: true });
  assert.equal(meta.client_id_metadata_document_supported, true);
});
