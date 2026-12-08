import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { KEY_PLACEHOLDER, connectKit } from '../../src/publish/connect-kit.js';
import {
  SERVER_SCHEMA,
  registryNamespace,
  registryServerJson,
} from '../../src/publish/registry.js';
import { as, createPresetServer } from '../helpers/api.js';
import { presetServer } from '../helpers/servers.js';
import { testApp } from '../helpers/setup.js';

const LOCAL = 'http://localhost:8080';
const HOSTED = 'https://agentcraft.onrender.com';
const CLIENT_IDS = ['chatgpt', 'desktop', 'gemini-cli', 'vscode', 'gemini-api', 'mcp-inspector'];

test('every AI app gets a walkthrough card with steps, snippets and a video slot', async () => {
  const kit = connectKit(await presetServer('glow'), { baseUrl: LOCAL, role: 'owner' });
  assert.deepEqual(
    kit.clients.map((c) => c.id),
    CLIENT_IDS,
  );
  assert.equal(kit.url, `${LOCAL}/mcp/test-glow`);
  assert.equal(kit.access, 'read, and propose changes that a person confirms');
  assert.equal(kit.publicAccess, null, 'private mode has no public address');
  for (const card of kit.clients) {
    assert.ok(card.name && card.bestFor, card.id);
    assert.ok(['oauth', 'key', 'none'].includes(card.signIn), card.id);
    assert.ok(card.steps.length >= 3, card.id);
    for (const step of card.steps) assert.ok(step.title.length > 3 && step.detail.length > 10);
    assert.equal(card.media.slot, `connect-${card.id}`);
    assert.ok(!('video' in card.media), 'media URLs belong to the website, not the API');
  }
  assert.ok(!/ack_|aat_|art_|Bearer [A-Za-z0-9]{10}/.test(JSON.stringify(kit)), 'no real secrets');
});

test('snippets are valid and use the key placeholder only', async () => {
  const kit = connectKit(await presetServer('glow'), { baseUrl: HOSTED, role: 'staff' });
  assert.equal(kit.access, 'read only');
  const byId = Object.fromEntries(kit.clients.map((c) => [c.id, c]));
  const [withSignIn, withKey] = byId.vscode.snippets.map((s) => JSON.parse(s.code));
  assert.deepEqual(withSignIn, {
    servers: { 'glow-co': { type: 'http', url: `${HOSTED}/mcp/test-glow` } },
  });
  assert.equal(withKey.inputs[0].password, true);
  assert.equal(withKey.servers['glow-co'].headers.Authorization, 'Bearer ${input:agentcraft-key}');
  assert.equal(
    byId['gemini-cli'].snippets[0].code,
    `gemini mcp add --transport http glow-co ${HOSTED}/mcp/test-glow`,
  );
  assert.ok(byId['gemini-cli'].snippets[1].code.includes(`Bearer ${KEY_PLACEHOLDER}`));
  const node = byId['gemini-api'].snippets[0].code;
  assert.match(node, /process\.env\.AGENTCRAFT_ACCESS_KEY/);
  assert.match(node, /process\.env\.GEMINI_API_KEY/);
  assert.equal(byId['gemini-api'].signIn, 'key');
  assert.equal(byId.chatgpt.note, null, 'a hosted https address needs no warning');
});

test('cloud-connected apps warn when the address is on this computer', async () => {
  const kit = connectKit(await presetServer('skyroute'), { baseUrl: LOCAL, role: 'staff' });
  const notes = Object.fromEntries(kit.clients.map((c) => [c.id, c.note]));
  assert.match(notes.chatgpt, /public https address/);
  assert.match(notes.desktop, /public https address/);
  assert.equal(notes['gemini-cli'], null);
  assert.equal(kit.publicAccess.url, `${LOCAL}/mcp/test-skyroute/public`);
});

test('server.json follows the registry schema, for public mode only', async () => {
  const entry = registryServerJson(await presetServer('skyroute'), { baseUrl: HOSTED });
  assert.equal(entry.$schema, SERVER_SCHEMA);
  assert.equal(entry.name, 'com.onrender.agentcraft/skyroute-airways');
  assert.match(entry.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(entry.title.length <= 100 && entry.description.length <= 100);
  assert.match(entry.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(entry.remotes, [
    { type: 'streamable-http', url: `${HOSTED}/mcp/test-skyroute/public` },
  ]);
  assert.equal(registryServerJson(await presetServer('glow'), { baseUrl: HOSTED }), null);
  assert.equal(registryNamespace(LOCAL), 'localhost');

  const wordy = { ...(await presetServer('skyroute')), purpose: 'word '.repeat(40) };
  const clipped = registryServerJson(wordy, { baseUrl: HOSTED }).description;
  assert.ok(clipped.length <= 100 && clipped.endsWith('…') && !clipped.includes('wor…'));
});

test('kit and server.json routes: members only, server.json only in public mode', async () => {
  const app = testApp();
  const glow = await createPresetServer(app, 'tok-owner', 'glow');
  const sky = await createPresetServer(app, 'tok-owner', 'skyroute');
  await as(app, 'tok-owner')
    .post(`/api/servers/${glow}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });

  const kit = await as(app, 'tok-staff').get(`/api/servers/${glow}/connect`);
  assert.equal(kit.status, 200);
  assert.equal(kit.headers['cache-control'], 'no-store');
  assert.equal(kit.body.access, 'read only');
  assert.equal(kit.body.clients.length, CLIENT_IDS.length);
  assert.equal((await as(app, 'tok-stranger').get(`/api/servers/${glow}/connect`)).status, 404);
  assert.equal((await request(app).get(`/api/servers/${glow}/connect`)).status, 401);

  const entry = await as(app, 'tok-owner').get(`/api/servers/${sky}/server.json`);
  assert.equal(entry.status, 200);
  assert.match(entry.headers['content-disposition'], /filename="server.json"/);
  assert.equal(entry.body.remotes[0].type, 'streamable-http');
  const none = await as(app, 'tok-owner').get(`/api/servers/${glow}/server.json`);
  assert.equal(none.status, 404);
  assert.match(none.body.error.message, /public-mode/);
});
