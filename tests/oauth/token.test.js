import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { pkceMatches } from '../../src/oauth/grants.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { approvedCode, connectWithOAuth, pkcePair, tokenRequest } from '../helpers/oauth.js';

const REDIRECT = 'https://app.example/callback';
const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

const setup = async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  /** Status of an MCP request made with a bearer token. */
  const mcpStatus = async (token, serverId = id) =>
    (
      await request(app)
        .post(`/mcp/${serverId}`)
        .set('Authorization', `Bearer ${token}`)
        .set('Accept', 'application/json, text/event-stream')
        .set('Mcp-Protocol-Version', '2025-06-18')
        .send(rpc)
    ).status;
  return { clock, store, app, id, mcpStatus };
};

const exchange = (app, id, { clientId, code, verifier }, extra = {}) =>
  tokenRequest(app, id, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
    ...extra,
  });

test('a code and its PKCE verifier buy an access token and a refresh token', async () => {
  const { store, app, id, mcpStatus } = await setup();
  const approved = await approvedCode(app, id);
  const res = await exchange(app, id, approved, { resource: `http://localhost:8080/mcp/${id}` });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers.pragma, 'no-cache');
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.match(res.body.access_token, /^aat_[A-Za-z0-9_-]{43}$/);
  assert.match(res.body.refresh_token, /^art_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(
    { ...res.body, access_token: 'x', refresh_token: 'y' },
    {
      access_token: 'x',
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: 'y',
      scope: 'agentcraft.read agentcraft.write',
    },
  );
  assert.notEqual(await mcpStatus(res.body.access_token), 401);
  const created = store
    .get(id)
    .audit.entries()
    .find((e) => e.type === 'oauth_grant_created');
  assert.deepEqual(created.details, { app: 'Test App', scope: 'agentcraft.read agentcraft.write' });
  assert.equal(created.actor.kind, 'owner');
  const stored = JSON.stringify([...store.get(id).oauth.tokens.keys()]);
  assert.ok(!stored.includes(res.body.access_token) && !stored.includes(res.body.refresh_token));
});

test('code checks: PKCE, redirect, client, expiry and resource', async () => {
  const { clock, app, id } = await setup();
  const approved = await approvedCode(app, id);
  const other = await approvedCode(app, id);
  const cases = [
    [{ code_verifier: pkcePair().verifier }, 'invalid_grant'],
    [{ code_verifier: 'too-short' }, 'invalid_grant'],
    [{ redirect_uri: 'https://app.example/other' }, 'invalid_grant'],
    [{ client_id: other.clientId }, 'invalid_grant'],
    [{ resource: 'https://elsewhere.example/mcp' }, 'invalid_target'],
    [{ code: 'acd_nope' }, 'invalid_grant'],
  ];
  for (const [extra, error] of cases) {
    const res = await exchange(app, id, approved, extra);
    assert.equal(res.status, 400, JSON.stringify(extra));
    assert.equal(res.body.error, error, JSON.stringify(extra));
  }
  clock.advance(2 * 60_000 + 1);
  const late = await exchange(app, id, approved);
  assert.equal(late.body.error, 'invalid_grant', 'codes last two minutes');
});

test('a reused code fails and revokes the tokens it bought', async () => {
  const { app, id, mcpStatus } = await setup();
  const approved = await approvedCode(app, id);
  const first = await exchange(app, id, approved);
  assert.equal(first.status, 200);
  const again = await exchange(app, id, approved);
  assert.equal(again.status, 400);
  assert.match(again.body.error_description, /already used/);
  assert.equal(await mcpStatus(first.body.access_token), 401);
  const refresh = await tokenRequest(app, id, {
    grant_type: 'refresh_token',
    refresh_token: first.body.refresh_token,
    client_id: approved.clientId,
  });
  assert.equal(refresh.body.error, 'invalid_grant');
});

test('refresh tokens rotate; replaying an old one revokes the whole connection', async () => {
  const { app, id, mcpStatus } = await setup();
  const { clientId, tokens } = await connectWithOAuth(app, id);
  const refresh = (token) =>
    tokenRequest(app, id, {
      grant_type: 'refresh_token',
      refresh_token: token,
      client_id: clientId,
    });
  const second = await refresh(tokens.refresh_token);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.refresh_token, tokens.refresh_token);
  assert.equal(await mcpStatus(second.body.access_token), 200);
  const replay = await refresh(tokens.refresh_token);
  assert.equal(replay.status, 400);
  assert.match(replay.body.error_description, /already used/);
  assert.equal(await mcpStatus(second.body.access_token), 401, 'the family is revoked');
  assert.equal((await refresh(second.body.refresh_token)).body.error, 'invalid_grant');
});

test('tokens follow the role: staff get read only; removal stops tokens and refreshes', async () => {
  const { store, app, id, mcpStatus } = await setup();
  const { clientId, tokens } = await connectWithOAuth(app, id, { token: 'tok-staff' });
  assert.equal(tokens.scope, 'agentcraft.read');
  assert.equal(await mcpStatus(tokens.access_token), 200);
  const members = await as(app, 'tok-owner').get(`/api/servers/${id}/members`);
  await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${members.body.members[0].id}`);
  assert.equal(await mcpStatus(tokens.access_token), 401);
  const refresh = await tokenRequest(app, id, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  });
  assert.equal(refresh.body.error, 'invalid_grant');
  const removed = store
    .get(id)
    .audit.entries()
    .find((e) => e.type === 'member_removed');
  assert.deepEqual(removed.details, {
    email: 'staff@acme.example',
    keysRevoked: 0,
    appsRevoked: 1,
  });
});

test('tokens are bound to their server and expire after an hour', async () => {
  const { clock, app, id, mcpStatus } = await setup();
  const other = await createPresetServer(app, 'tok-owner', 'exchange');
  const { tokens } = await connectWithOAuth(app, id);
  assert.equal(await mcpStatus(tokens.access_token, other), 401);
  clock.advance(60 * 60_000);
  assert.equal(await mcpStatus(tokens.access_token), 401);
});

test('token endpoint request errors', async () => {
  const { app, id } = await setup();
  const approved = await approvedCode(app, id);
  const post = (fields) => tokenRequest(app, id, fields);
  assert.equal((await post({})).body.error, 'invalid_request');
  assert.equal((await post({ grant_type: 'password' })).body.error, 'unsupported_grant_type');
  const noClient = await post({ grant_type: 'authorization_code', client_id: 'nope' });
  assert.equal(noClient.status, 401);
  assert.equal(noClient.body.error, 'invalid_client');
  const missing = await post({ grant_type: 'authorization_code', client_id: approved.clientId });
  assert.equal(missing.body.error, 'invalid_request');
  const noRefresh = await post({ grant_type: 'refresh_token', client_id: approved.clientId });
  assert.equal(noRefresh.body.error, 'invalid_request');
  const basic = await request(app).post(`/oauth/${id}/token`).auth(approved.clientId, '').send({
    grant_type: 'authorization_code',
    code: approved.code,
    redirect_uri: REDIRECT,
    code_verifier: approved.verifier,
  });
  assert.equal(basic.status, 200, 'JSON body and client id in Basic credentials');
  const unknownServer = await tokenRequest(app, 's-00000000000000000000', {
    grant_type: 'refresh_token',
  });
  assert.equal(unknownServer.status, 404);
});

test('revocation always answers 200 and ends the connection', async () => {
  const { store, app, id, mcpStatus } = await setup();
  const { tokens } = await connectWithOAuth(app, id);
  const revoke = (fields) => request(app).post(`/oauth/${id}/revoke`).type('form').send(fields);
  assert.equal((await revoke({ token: 'aat_unknown' })).status, 200);
  assert.equal((await revoke({})).status, 400);
  const res = await revoke({ token: tokens.refresh_token, token_type_hint: 'refresh_token' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(await mcpStatus(tokens.access_token), 401);
  assert.equal((await revoke({ token: tokens.access_token })).status, 200, 'idempotent');
  const revoked = store
    .get(id)
    .audit.entries()
    .filter((e) => e.type === 'oauth_grant_revoked');
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].details.by, 'app');
});

test('PKCE comparison', () => {
  const { verifier, challenge } = pkcePair();
  assert.ok(pkceMatches(verifier, challenge));
  assert.ok(!pkceMatches(`${verifier}x`, challenge));
  assert.ok(!pkceMatches('a'.repeat(129), challenge), 'verifier too long');
  assert.ok(!pkceMatches(verifier, 'short'));
});
