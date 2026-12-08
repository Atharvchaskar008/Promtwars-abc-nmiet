import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createMemoryStore, seedDemoServers } from '../../src/store/memory-store.js';
import { noAccessMessage } from '../../src/oauth/authorize.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { bearer } from '../helpers/auth.js';
import { authorizeQuery, pkcePair, registerClient, startAuthorization } from '../helpers/oauth.js';

const ISSUER = (id) => `http://localhost:8080/oauth/${id}`;

const setup = async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner');
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const clientId = await registerClient(app, id);
  const { challenge } = pkcePair();
  const query = (over = {}) => authorizeQuery({ clientId, challenge, ...over });
  const authorize = (over) => request(app).get(`/oauth/${id}/authorize`).query(query(over));
  return { clock, store, app, id, clientId, query, authorize };
};

const redirectParams = (res) => Object.fromEntries(new URL(res.headers.location).searchParams);

test('a valid request is kept and the browser goes to the consent page', async () => {
  const { store, id, authorize } = await setup();
  const res = await authorize({
    scope: 'agentcraft.read',
    resource: `http://localhost:8080/mcp/${id}`,
  });
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location, 'http://localhost:8080');
  assert.equal(location.pathname, '/oauth/consent.html');
  assert.equal(location.searchParams.get('server'), id);
  const reqId = location.searchParams.get('request');
  assert.match(reqId, /^req_[A-Za-z0-9_-]{32}$/);
  const pending = store.get(id).oauth.requests.get(reqId);
  assert.equal(pending.scope, 'staff');
  assert.equal(pending.state, 'xyz-123');
  assert.equal(res.headers['access-control-allow-origin'], undefined, 'no CORS on authorize');
});

test('an unknown app or return address shows a page and never redirects', async () => {
  const { app, authorize } = await setup();
  const cases = [
    [{ client_id: 'not-registered' }, /Unknown app/],
    [{ client_id: ['a', 'b'] }, /Unknown app/],
    [{ redirect_uri: 'https://evil.example/callback' }, /Unknown return address/],
    [{ redirect_uri: 'https://app.example/callback#x' }, /Unknown return address/],
  ];
  for (const [over, title] of cases) {
    const res = await authorize(over);
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.equal(res.headers.location, undefined);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.match(res.text, title);
  }
  const unknown = await request(app).get('/oauth/s-00000000000000000000/authorize');
  assert.equal(unknown.status, 404);
  assert.match(unknown.text, /Unknown server/);
});

test('other problems redirect back with the error, the state and the issuer', async () => {
  const { id, authorize } = await setup();
  const cases = [
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge: undefined }, 'invalid_request'],
    [{ code_challenge: 'short' }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge_method: undefined }, 'invalid_request'],
    [{ scope: 'agentcraft.read\u0000' }, 'invalid_scope'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    [{ resource: `http://localhost:8080/mcp/${id}/public` }, 'invalid_target'],
  ];
  for (const [over, error] of cases) {
    const res = await authorize(over);
    assert.equal(res.status, 302, JSON.stringify(over));
    assert.ok(res.headers.location.startsWith('https://app.example/callback?'));
    const params = redirectParams(res);
    assert.equal(params.error, error, JSON.stringify(over));
    assert.equal(params.state, 'xyz-123');
    assert.equal(params.iss, ISSUER(id));
  }
  const longState = redirectParams(await authorize({ state: 'x'.repeat(1001) }));
  assert.equal(longState.error, 'invalid_request');
  assert.equal(longState.state, undefined, 'an invalid state is not echoed');
});

test('the consent page learns what is asked and what the viewer would get', async () => {
  const { app, id, query } = await setup();
  const reqId = await startAuthorization(app, id, query());
  const url = `/oauth/${id}/requests/${reqId}`;
  const anonymous = await request(app).get(url);
  assert.equal(anonymous.status, 200);
  assert.deepEqual(
    { ...anonymous.body, expiresAt: undefined },
    {
      serverName: 'SkyRoute Airways',
      clientName: 'Test App',
      clientHost: null,
      redirectHost: 'app.example',
      scopes: ['agentcraft.read', 'agentcraft.write'],
      expiresAt: undefined,
      viewer: null,
    },
  );
  const staff = await request(app).get(url).set('Authorization', bearer('tok-staff'));
  assert.deepEqual(staff.body.viewer, {
    email: 'staff@acme.example',
    isGuest: false,
    role: 'staff',
    scopes: ['agentcraft.read'],
    problem: null,
  });
  const stranger = await request(app).get(url).set('Authorization', bearer('tok-stranger'));
  assert.equal(stranger.body.viewer.role, null);
  assert.match(stranger.body.viewer.problem, /Ask its owner to add stranger@/);
  const badToken = await request(app).get(url).set('Authorization', 'Bearer nonsense');
  assert.equal(badToken.body.viewer, null);
  assert.equal((await request(app).get(`/oauth/${id}/requests/req_nope`)).status, 404);
});

test('approving issues a single-use code to the registered redirect; strangers get 403', async () => {
  const { store, app, id, query } = await setup();
  const reqId = await startAuthorization(app, id, query({ scope: 'agentcraft.write' }));
  const decide = (token, approve) => {
    const req = request(app).post(`/oauth/${id}/requests/${reqId}/decision`).send({ approve });
    return token ? req.set('Authorization', bearer(token)) : req;
  };
  assert.equal((await decide(null, true)).status, 401, 'approving needs sign-in');
  assert.equal((await decide('tok-owner', 'yes')).status, 400);
  const stranger = await decide('tok-stranger', true);
  assert.equal(stranger.status, 403);
  assert.match(stranger.body.error.message, /Ask its owner to add stranger@/);
  const guest = await decide('tok-guest', true);
  assert.match(guest.body.error.message, /guest session/);
  const ok = await decide('tok-staff', true);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  const back = new URL(ok.body.redirect);
  assert.equal(back.origin + back.pathname, 'https://app.example/callback');
  assert.match(back.searchParams.get('code'), /^acd_[A-Za-z0-9_-]{43}$/);
  assert.equal(back.searchParams.get('state'), 'xyz-123');
  assert.equal(back.searchParams.get('iss'), ISSUER(id));
  const { codes, requests } = store.get(id).oauth;
  assert.equal(requests.size, 0, 'the request is used up');
  const [[key, code]] = [...codes];
  assert.notEqual(key, back.searchParams.get('code'), 'only the hash is stored');
  assert.equal(code.scope, 'staff', 'write was asked, the staff role caps it');
  assert.equal(code.user.email, 'staff@acme.example');
  assert.equal((await decide('tok-staff', true)).status, 404, 'no second decision');
});

test('denying needs no sign-in and returns access_denied; requests expire', async () => {
  const { clock, app, id, query } = await setup();
  const reqId = await startAuthorization(app, id, query());
  const denied = await request(app)
    .post(`/oauth/${id}/requests/${reqId}/decision`)
    .send({ approve: false });
  assert.equal(denied.status, 200);
  const params = Object.fromEntries(new URL(denied.body.redirect).searchParams);
  assert.deepEqual(params, { error: 'access_denied', state: 'xyz-123', iss: ISSUER(id) });
  const late = await startAuthorization(app, id, query());
  clock.advance(10 * 60_000 + 1);
  const expired = await request(app)
    .post(`/oauth/${id}/requests/${late}/decision`)
    .set('Authorization', bearer('tok-owner'))
    .send({ approve: true });
  assert.equal(expired.status, 404);
  assert.match(expired.body.error.message, /expired/);
});

test('demo servers explain that they have no sign-in', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  await seedDemoServers(store, { clock });
  const message = noAccessMessage(store.get('demo-skyroute'), { email: 'a@b.example' });
  assert.match(message, /public URL/);
  assert.match(noAccessMessage({}, { email: null, emailVerified: false }), /not verified/);
});
