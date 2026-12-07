import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { bearer } from '../helpers/auth.js';
import { listenAt } from '../helpers/mcp.js';

/**
 * An AI app as the official MCP client sees it: it stores what the SDK hands it and records
 * the authorization URL instead of opening a browser.
 */
class TestAppProvider {
  redirectUrl = 'http://127.0.0.1:7777/callback';
  clientMetadata = {
    client_name: 'E2E App',
    redirect_uris: [this.redirectUrl],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
  state = () => 'state-e2e';
  clientInformation = () => this.client;
  saveClientInformation = (client) => {
    this.client = client;
  };
  tokens = () => this.saved;
  saveTokens = (tokens) => {
    this.saved = tokens;
  };
  redirectToAuthorization = (url) => {
    this.authorizationUrl = url;
  };
  saveCodeVerifier = (verifier) => {
    this.verifier = verifier;
  };
  codeVerifier = () => this.verifier;
  invalidateCredentials = (scope) => {
    if (scope === 'all' || scope === 'tokens') this.saved = undefined;
    if (scope === 'all' || scope === 'client') this.client = undefined;
  };
}

const connect = async (url, provider) => {
  const client = new Client({ name: 'e2e-app', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider });
  await client.connect(transport);
  return { client, transport };
};

/** Plays the person in the browser: follow authorize, then decide on the consent page. */
async function consent(app, authorizationUrl, token) {
  const authorize = await request(app).get(authorizationUrl.pathname + authorizationUrl.search);
  assert.equal(authorize.status, 302, authorize.text);
  const consentUrl = new URL(authorize.headers.location, 'http://x');
  assert.equal(consentUrl.pathname, '/oauth/consent.html');
  const { server, request: reqId } = Object.fromEntries(consentUrl.searchParams);
  const decision = await request(app)
    .post(`/oauth/${server}/requests/${reqId}/decision`)
    .set('Authorization', bearer(token))
    .send({ approve: true });
  assert.equal(decision.status, 200);
  return new URL(decision.body.redirect);
}

test('an AI app signs in with OAuth, uses its role, refreshes, and loses access on removal', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const { base, app, close } = await listenAt((baseUrl) =>
    testApp({ store, clock, config: testConfig({ PUBLIC_BASE_URL: baseUrl }) }),
  );
  try {
    const id = await createPresetServer(app, 'tok-owner');
    await as(app, 'tok-owner')
      .post(`/api/servers/${id}/members`)
      .send({ email: 'staff@acme.example', role: 'staff' });
    const mcpUrl = `${base}/mcp/${id}`;
    const provider = new TestAppProvider();

    // 1. Unauthenticated: the SDK discovers metadata, registers, and asks for a browser.
    await assert.rejects(connect(mcpUrl, provider), /Unauthorized/i);
    const authUrl = provider.authorizationUrl;
    assert.equal(authUrl.origin + authUrl.pathname, `${base}/oauth/${id}/authorize`);
    assert.equal(authUrl.searchParams.get('resource'), mcpUrl);
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authUrl.searchParams.get('scope'), 'agentcraft.read agentcraft.write');
    assert.equal(provider.client.client_name, 'E2E App');

    // 2. The person approves; the app finishes with the code (the issuer is checked too).
    const callback = await consent(app, authUrl, 'tok-staff');
    assert.equal(callback.searchParams.get('state'), 'state-e2e');
    assert.equal(callback.searchParams.get('iss'), `${base}/oauth/${id}`);
    const pending = new StreamableHTTPClientTransport(new URL(mcpUrl), { authProvider: provider });
    await pending.finishAuth(callback.searchParams.get('code'), callback.searchParams.get('iss'));
    assert.equal(provider.saved.scope, 'agentcraft.read', 'a staff member gets read only');

    // 3. Connected: staff tools only, calls audited under the person and the app.
    let { client } = await connect(mcpUrl, provider);
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes('search_customers'));
    assert.ok(!names.some((n) => n.startsWith('propose_')));
    await client.callTool({ name: 'about_server', arguments: {} });
    const call = store
      .get(id)
      .audit.entries()
      .findLast((e) => e.type === 'tool_call');
    assert.equal(call.actor.label, 'staff@acme.example · E2E App');
    await client.close();

    // 4. An hour later the access token has expired: the SDK refreshes and carries on.
    const firstRefresh = provider.saved.refresh_token;
    clock.advance(61 * 60_000);
    ({ client } = await connect(mcpUrl, provider));
    assert.ok((await client.listTools()).tools.length > 0);
    assert.notEqual(provider.saved.refresh_token, firstRefresh, 'refresh tokens rotate');
    await client.close();

    // 5. The member sees the connection; then the owner removes the member: access ends.
    const mine = await as(app, 'tok-staff').get(`/api/servers/${id}/connections`);
    assert.equal(mine.body.connections.length, 1);
    assert.equal(mine.body.connections[0].app, 'E2E App');
    const members = await as(app, 'tok-owner').get(`/api/servers/${id}/members`);
    await as(app, 'tok-owner').delete(`/api/servers/${id}/members/${members.body.members[0].id}`);
    const direct = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.saved.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(direct.status, 401);
    assert.match(direct.headers.get('www-authenticate'), /error="invalid_token"/);
    provider.authorizationUrl = null;
    await assert.rejects(connect(mcpUrl, provider), /Unauthorized/i);
    assert.ok(provider.authorizationUrl, 'the app is sent back to sign in');
    const consentAgain = await request(app).get(
      provider.authorizationUrl.pathname + provider.authorizationUrl.search,
    );
    const reqId = new URL(consentAgain.headers.location, 'http://x').searchParams.get('request');
    const refused = await request(app)
      .post(`/oauth/${id}/requests/${reqId}/decision`)
      .set('Authorization', bearer('tok-staff'))
      .send({ approve: true });
    assert.equal(refused.status, 403, 'a removed member cannot approve again');
  } finally {
    await close();
  }
});
