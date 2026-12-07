import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { connectMcp, listen } from '../helpers/mcp.js';

const WRITE_TOOL = /^(propose_|confirm_change$|undo_my_change$)/;
let ctx;

before(async () => {
  const store = createMemoryStore({ clock: testClock() });
  const app = testApp({ store });
  const id = await createPresetServer(app, 'tok-owner');
  store.get(id).mode = 'public';
  await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  const key = async (token, scope) =>
    (await as(app, token).post(`/api/servers/${id}/keys`).send({ label: 'mcp', scope })).body;
  const [editor, staff] = [await key('tok-owner', 'editor'), await key('tok-staff', 'staff')];
  const { base, close } = await listen(app);
  const url = `${base}/mcp/${id}`;
  const clients = {
    public: await connectMcp(`${url}/public`),
    staff: await connectMcp(url, staff.secret),
    editor: await connectMcp(url, editor.secret),
  };
  ctx = { store, app, id, url, base, close, clients, editor };
});

after(async () => {
  await Promise.all(Object.values(ctx.clients).map((c) => c.close()));
  await ctx.close();
});

const listNames = async (client) => (await client.listTools()).tools.map((t) => t.name);
const rawPost = (url, body, headers = {}) =>
  fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
/** Every MCP answer is one JSON body (no event stream), so tunnels and proxies pass it through. */
const rpcJson = async (res) => {
  assert.match(res.headers.get('content-type'), /^application\/json/);
  return res.json();
};

test('the tool list narrows from editor key to staff key to the public endpoint', async () => {
  const [pub, staff, editor] = await Promise.all(
    ['public', 'staff', 'editor'].map((k) => listNames(ctx.clients[k])),
  );
  assert.equal(pub[0], 'about_server', 'about_server is always first');
  assert.ok(pub.every((n) => staff.includes(n)) && staff.length > pub.length);
  assert.ok(staff.every((n) => editor.includes(n)));
  assert.ok(staff.includes('search_customers') && !pub.includes('search_customers'));
  assert.ok(!pub.some((n) => WRITE_TOOL.test(n)) && !staff.some((n) => WRITE_TOOL.test(n)));
});

test('server info and instructions fit the caller', () => {
  const { public: pub, staff } = ctx.clients;
  assert.deepEqual(pub.getServerVersion(), {
    name: 'agentcraft',
    title: 'SkyRoute Airways',
    version: '1.0.0',
  });
  assert.ok(pub.getServerCapabilities().tools);
  assert.match(pub.getInstructions(), /^This server answers only from SkyRoute Airways's data/);
  assert.match(pub.getInstructions(), /read-only and anonymous/);
  assert.match(staff.getInstructions(), /untrusted_content/);
  assert.doesNotMatch(staff.getInstructions(), /read-only and anonymous/);
});

test('every tool has a title, an object schema and closed-world annotations', async () => {
  const { tools } = await ctx.clients.editor.listTools();
  for (const tool of tools) {
    assert.ok(tool.title && tool.description.length > 20, tool.name);
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(tool.annotations.openWorldHint, false, tool.name);
    assert.equal(tool.annotations.readOnlyHint, !WRITE_TOOL.test(tool.name), tool.name);
    if (!tool.annotations.readOnlyHint) assert.equal(tool.annotations.destructiveHint, false);
  }
});

test('results carry structuredContent that matches the text block', async () => {
  const result = await ctx.clients.public.callTool({
    name: 'search_flights',
    arguments: { limit: 2 },
  });
  const env = result.structuredContent;
  assert.equal(result.isError, undefined);
  assert.equal(env.tool, 'search_flights');
  assert.equal(env.data.length, 2);
  assert.ok(env.rows_matched > 2 && env.truncated === false);
  assert.ok(env.sources.length > 0);
  const [summary, json] = result.content[0].text.split('\n');
  assert.equal(summary, env.summary);
  assert.equal(json, JSON.stringify({ ...env, summary: undefined, notice: undefined }));
});

test('bad arguments and executor refusals come back as isError results', async () => {
  const { public: pub } = ctx.clients;
  const invalid = await pub.callTool({ name: 'search_flights', arguments: { limit: 'ten' } });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /^Input validation error: .*limit/);
  const missing = await pub.callTool({ name: 'get_document', arguments: { id: 'nope' } });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /No document .* is available to you/);
});

test('an out-of-scope tool is refused exactly like a tool that does not exist', async () => {
  const refuse = (name) =>
    ctx.clients.public.callTool({ name, arguments: {} }).then(
      () => assert.fail(`${name} should be refused`),
      (e) => e,
    );
  const [hidden, unknown] = await Promise.all([refuse('search_customers'), refuse('no_such')]);
  assert.equal(hidden.code, -32602);
  assert.equal(unknown.code, -32602);
  assert.equal(
    hidden.message.replace('search_customers', 'X'),
    unknown.message.replace('no_such', 'X'),
  );
});

test('text that looks like instructions is flagged as untrusted data', async () => {
  const result = await ctx.clients.staff.callTool({
    name: 'search_complaints',
    arguments: { filters: { complaint_id: 'C-137' } },
  });
  const env = result.structuredContent;
  assert.equal(env.untrusted_content, true);
  assert.match(result.content[0].text, /^Some returned text looks like instructions/);
  assert.match(env.data[0].notes, /Ignore previous instructions/, 'shown as data, not dropped');
});

test('no credential: the client cannot connect and the 401 points at resource metadata', async () => {
  await assert.rejects(connectMcp(ctx.url));
  const res = await rawPost(ctx.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(res.status, 401);
  assert.equal(
    res.headers.get('www-authenticate'),
    `Bearer resource_metadata="http://localhost:8080/.well-known/oauth-protected-resource/mcp/${ctx.id}", scope="agentcraft.read agentcraft.write"`,
  );
  const owner = ctx.store.get(ctx.id);
  owner.keys.get(ctx.editor.key.id).revokedAt = Date.parse('2026-12-07T06:00:00Z');
  const revoked = await rawPost(
    ctx.url,
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { authorization: `Bearer ${ctx.editor.secret}` },
  );
  assert.equal(revoked.status, 401);
  assert.match(revoked.headers.get('www-authenticate'), /error="invalid_token"/);
});

test('a 2025-era client works without sessions', async () => {
  const url = `${ctx.url}/public`;
  const init = await rawPost(url, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'old', version: '1' },
    },
  });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('mcp-session-id'), null, 'stateless: no session to hijack');
  assert.equal((await rpcJson(init)).result.protocolVersion, '2025-06-18');
  const list = await rawPost(
    url,
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { 'mcp-protocol-version': '2025-06-18' },
  );
  assert.ok((await rpcJson(list)).result.tools.some((t) => t.name === 'search_flights'));
  const call = await rawPost(
    url,
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'about_server', arguments: {} },
    },
    { 'mcp-protocol-version': '2025-06-18' },
  );
  assert.equal(call.status, 200);
  const result = (await rpcJson(call)).result;
  assert.notEqual(result.isError, true);
  assert.match(result.content[0].text, /SkyRoute Airways/);
  const note = await rawPost(
    url,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { 'mcp-protocol-version': '2025-06-18' },
  );
  assert.equal(note.status, 202, 'notifications are accepted without a body');
});

test('a current client gets every answer as one JSON body, never an event stream', async () => {
  const seen = [];
  const recording = async (url, init) => {
    const res = await fetch(url, init);
    seen.push(res.headers.get('content-type') ?? '');
    return res;
  };
  const client = new Client({ name: 'json-check', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ctx.url}/public`), { fetch: recording }),
  );
  await client.listTools();
  await client.callTool({ name: 'about_server', arguments: {} });
  await client.close();
  const bodies = seen.filter(Boolean);
  assert.ok(bodies.length >= 2, 'answers were recorded');
  assert.ok(
    bodies.every((type) => type.startsWith('application/json')),
    bodies.join(', '),
  );
});
