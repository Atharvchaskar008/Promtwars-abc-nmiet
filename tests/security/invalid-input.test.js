import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { LIMITS } from '../../src/config.js';
import { parseCsv } from '../../src/ingest/csv.js';
import { parseJsonTable } from '../../src/ingest/json.js';
import { ingestTables } from '../../src/ingest/index.js';
import { ingestDocuments } from '../../src/ingest/documents.js';
import { DomainRulesSchema, MAX_DOMAIN_RULES } from '../../src/store/team.js';
import { CreateKeySchema } from '../../src/access/keys.js';
import { issueInternalToken, verifyInternalToken } from '../../src/access/internal-token.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import {
  approvedCode,
  authorizeQuery,
  connectWithOAuth,
  pkcePair,
  registerClient,
  tokenRequest,
} from '../helpers/oauth.js';

const REDIRECT = 'https://app.example/callback';

const setup = async (config = testConfig()) => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock, config });
  const id = await createPresetServer(app, 'tok-owner');
  return { clock, store, app, id };
};

// ---- Boundaries: the last allowed value passes, one more fails ----

test('table size is counted in bytes, and the limit itself is allowed', () => {
  const limits = { ...LIMITS, maxTableBytes: 20 };
  assert.equal(parseCsv(`a\n${'x'.repeat(18)}`, limits).rows.length, 1, '20 bytes');
  assert.throws(() => parseCsv(`a\n${'x'.repeat(19)}`, limits), { status: 413 });
  assert.equal(parseCsv(`a\n${'é'.repeat(9)}`, limits).rows.length, 1, '11 characters, 20 bytes');
  assert.throws(() => parseCsv(`a\n${'é'.repeat(10)}`, limits), { status: 413 });
});

test('columns, tables, documents and document size at the limit and one past it', () => {
  const small = { ...LIMITS, maxColumns: 3, maxTables: 2, maxDocuments: 2, maxDocumentBytes: 10 };
  assert.equal(parseCsv('a,b,c\n1,2,3\n', small).columns.length, 3);
  assert.throws(() => parseCsv('a,b,c,d\n1,2,3,4\n', small), /Too many columns/);
  assert.equal(parseJsonTable('[{"a":1,"b":2,"c":3}]', small).columns.length, 3);
  assert.throws(() => parseJsonTable('[{"a":1,"b":2,"c":3,"d":4}]', small), /Too many columns/);

  const table = (name) => ({ name, format: 'csv', content: 'id\n1\n' });
  assert.equal(ingestTables([table('a'), table('b')], small).length, 2);
  assert.throws(() => ingestTables([table('a'), table('b'), table('c')], small), /Too many tables/);

  const doc = (title, content = 'x'.repeat(10)) => ({ title, content });
  assert.equal(ingestDocuments([doc('a'), doc('b')], small).length, 2);
  assert.throws(() => ingestDocuments([doc('a'), doc('b'), doc('c')], small), /Too many/);
  assert.throws(() => ingestDocuments([doc('a', 'x'.repeat(11))], small), { status: 413 });
});

test('domain rules and access keys at their limits', () => {
  const rules = (n) =>
    Array.from({ length: n }, (_, i) => ({ domain: `firm${i}.example`, role: 'staff' }));
  assert.ok(DomainRulesSchema.safeParse(rules(MAX_DOMAIN_RULES)).success);
  assert.ok(!DomainRulesSchema.safeParse(rules(MAX_DOMAIN_RULES + 1)).success);

  const key = (over) => CreateKeySchema.safeParse({ label: 'Front desk', scope: 'staff', ...over });
  assert.ok(key({ expiresInDays: 1 }).success);
  assert.ok(key({ expiresInDays: 365 }).success);
  for (const days of [0, 366, 1.5, '30', -1]) {
    assert.ok(!key({ expiresInDays: days }).success, `expiresInDays ${days}`);
  }
  assert.ok(key({ label: 'k'.repeat(200) }).success);
  assert.ok(!key({ label: 'k'.repeat(201) }).success);
  assert.ok(!key({ label: '\u0000\u0007 ' }).success, 'nothing printable left');
  assert.ok(!key({ scope: 'owner' }).success);
});

test('the audit page size is 1 to 1000', async () => {
  const { app, id } = await setup();
  const audit = (limit) => as(app, 'tok-owner').get(`/api/servers/${id}/audit?limit=${limit}`);
  assert.equal((await audit(1)).status, 200);
  assert.equal((await audit(1000)).status, 200);
  for (const limit of [0, 1001, -5, 'ten', '1e3x']) {
    assert.equal((await audit(limit)).status, 400, `limit=${limit}`);
  }
});

test('a plan description of exactly 10 characters is enough; padding does not count', async () => {
  const app = testApp();
  const plan = (description) => request(app).post('/api/plan').send({ description });
  assert.equal((await plan('Bakery 123')).status, 200);
  assert.equal((await plan('Bakery 12')).status, 400);
  assert.equal((await plan(`   ${'Bakery 12'}         `)).status, 400, 'trimmed to 9');
  assert.equal((await plan('\u0000'.repeat(20))).status, 400, 'control characters only');
});

// ---- Malformed request bodies ----

test('malformed or oversized JSON bodies get a clear 4xx, never a 500', async () => {
  const app = testApp();
  const raw = (path, body, token) => {
    const req = request(app).post(path).set('Content-Type', 'application/json');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };
  for (const body of ['{"description":', '{description: "x"}', 'null', '"text"', '42']) {
    const res = await raw('/api/plan', body);
    assert.equal(res.status, 400, body);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR', body);
  }
  assert.equal((await raw('/api/plan', '[]')).status, 400, 'an array is not a plan request');
  assert.equal((await raw('/api/servers', '{"name":', 'tok-owner')).status, 400);
  const huge = JSON.stringify({ description: 'x'.repeat(1024 * 1024 + 10) });
  assert.equal((await raw('/api/plan', huge)).status, 413);
});

test('JSON and CSV keys like __proto__ become ordinary column names', () => {
  const json = parseJsonTable('[{"__proto__":{"polluted":1},"constructor":"x","a":2}]', LIMITS);
  assert.deepEqual(json.columns, ['proto', 'constructor', 'a']);
  assert.equal(Object.getPrototypeOf(json.rows[0]), Object.prototype);
  const csv = parseCsv('__proto__,constructor\n1,2\n', LIMITS);
  assert.deepEqual(csv.columns, ['proto', 'constructor']);
  assert.equal({}.polluted, undefined, 'Object.prototype is untouched');
});

// ---- Malformed OAuth parameters ----

test('registration accepts up to five return addresses and needs at least one grant type', async () => {
  const { app, id } = await setup();
  const register = (body) => request(app).post(`/oauth/${id}/register`).send(body);
  const uris = (n) => Array.from({ length: n }, (_, i) => `https://app.example/cb${i}`);
  assert.equal((await register({ redirect_uris: uris(5) })).status, 201);
  assert.equal((await register({ redirect_uris: uris(6) })).status, 400);
  const noGrants = await register({ redirect_uris: uris(1), grant_types: [] });
  assert.equal(noGrants.status, 400);
  assert.equal(noGrants.body.error, 'invalid_client_metadata');
  assert.equal((await register({ redirect_uris: 'https://app.example/cb' })).status, 400);
});

test('an app registered without authorization codes cannot start a sign-in', async () => {
  const { app, id } = await setup();
  const reg = await request(app)
    .post(`/oauth/${id}/register`)
    .send({ redirect_uris: [REDIRECT], grant_types: ['refresh_token'] });
  assert.equal(reg.status, 201);
  const { challenge } = pkcePair();
  const res = await request(app)
    .get(`/oauth/${id}/authorize`)
    .query(authorizeQuery({ clientId: reg.body.client_id, challenge }));
  assert.equal(res.status, 302);
  const params = new URL(res.headers.location).searchParams;
  assert.equal(params.get('error'), 'unauthorized_client');
  assert.equal(params.get('state'), 'xyz-123');
});

test('a server full of connected apps refuses new registrations', async () => {
  const config = { ...testConfig(), limits: { ...LIMITS, maxOAuthClientsPerServer: 1 } };
  const { app, store, id } = await setup(config);
  const clientId = await registerClient(app, id);
  store.get(id).oauth.grants.set('g-live', { id: 'g-live', clientId, revokedAt: null });
  const res = await request(app)
    .post(`/oauth/${id}/register`)
    .send({ redirect_uris: [REDIRECT] });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_client_metadata');
  assert.match(res.body.error_description, /too many connected apps/);
});

test('a broken Basic header or a non-string client id is an unknown client', async () => {
  const { app, id } = await setup();
  const approved = await approvedCode(app, id);
  const fields = {
    grant_type: 'authorization_code',
    code: approved.code,
    redirect_uri: REDIRECT,
    code_verifier: approved.verifier,
  };
  const badEncoding = Buffer.from('%E0%A4%A:').toString('base64');
  const basic = await request(app)
    .post(`/oauth/${id}/token`)
    .set('Authorization', `Basic ${badEncoding}`)
    .type('form')
    .send(fields);
  assert.equal(basic.status, 401);
  assert.equal(basic.body.error, 'invalid_client');
  const arrayId = await request(app)
    .post(`/oauth/${id}/token`)
    .send({ ...fields, client_id: [approved.clientId] });
  assert.equal(arrayId.status, 401);
  const good = await tokenRequest(app, id, { ...fields, client_id: approved.clientId });
  assert.equal(good.status, 200, 'the code was not spent by the failed attempts');
});

test('removing a domain rule ends the refresh of a connection it allowed', async () => {
  const { app, store, id } = await setup();
  const rule = (domainRules) =>
    as(app, 'tok-owner').patch(`/api/servers/${id}/settings`).send({ domainRules });
  assert.equal((await rule([{ domain: 'acme.example', role: 'staff' }])).status, 200);
  const { clientId, tokens } = await connectWithOAuth(app, id, { token: 'tok-editor' });
  assert.equal((await rule([])).status, 200);
  const res = await tokenRequest(app, id, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_grant');
  assert.match(res.body.error_description, /no longer have access/);
  const grants = [...store.get(id).oauth.grants.values()];
  assert.ok(
    grants.every((g) => g.revokedAt),
    'the connection is revoked',
  );
});

test('only the newest 200 revoked connections are kept', async () => {
  const { app, store, id } = await setup();
  const { grants } = store.get(id).oauth;
  for (let i = 0; i < 201; i += 1) {
    grants.set(`g-old-${i}`, { id: `g-old-${i}`, clientId: 'gone', revokedAt: i + 1 });
  }
  await connectWithOAuth(app, id);
  assert.equal(grants.size, 201, '200 revoked + the new one');
  assert.ok(!grants.has('g-old-0'), 'the oldest revoked connection is dropped');
  assert.ok(grants.has('g-old-200'));
});

// ---- Internal tokens and settings ----

test('issuing an internal token clears expired ones', () => {
  const server = { internalTokens: new Map() };
  const holder = { scope: 'editor', label: 'Test', uid: 'uid-owner' };
  const opts = (now) => ({ pepper: 'pepper', now, ttlMs: 10 });
  const first = issueInternalToken(server, holder, opts(0));
  assert.deepEqual(verifyInternalToken(server, first, { pepper: 'pepper', now: 9 }), {
    ...holder,
    expiresAt: 10,
  });
  issueInternalToken(server, holder, opts(10));
  assert.equal(server.internalTokens.size, 1, 'the expired token was removed');
  assert.equal(verifyInternalToken(server, first, { pepper: 'pepper', now: 10 }), null);
});

test('public mode with nothing public warns the owner', async () => {
  const app = testApp();
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({
      name: 'Acme Orders',
      purpose: 'Answer questions about orders',
      goals: ['sales'],
      tables: [{ name: 'orders.csv', content: 'order_id,amount\nO-1,1200\n' }],
    });
  assert.equal(created.status, 201);
  const res = await as(app, 'tok-owner')
    .patch(`/api/servers/${created.body.server.id}/settings`)
    .send({ mode: 'public' });
  assert.equal(res.status, 200);
  assert.ok(res.body.warnings.some((w) => /nothing is marked public/.test(w)));
});
