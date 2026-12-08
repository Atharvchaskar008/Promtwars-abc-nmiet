import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { LIMITS } from '../../src/config.js';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { createUploadStore } from '../../src/store/uploads.js';
import { dataUsage } from '../../src/app.js';
import { as } from '../helpers/api.js';
import { bearer } from '../helpers/auth.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';

const root = await mkdtemp(join(tmpdir(), 'agentcraft-uploads-test-'));
const engines = [];
after(async () => {
  await Promise.all(engines.map((e) => e.close()));
  await rm(root, { recursive: true, force: true });
});

let serial = 0;
/** An app with its own data folder, upload folder and (optionally) smaller limits. */
function setup(limits = {}) {
  serial += 1;
  const dir = join(root, `case-${serial}`);
  const config = { ...testConfig(), limits: { ...LIMITS, ...limits } };
  const clock = testClock();
  const engine = createDataEngine({ dataDir: join(dir, 'data'), threads: 1 });
  engines.push(engine);
  const store = createMemoryStore({ clock, engine, limits: config.limits });
  const uploads = createUploadStore({
    dir: join(dir, 'uploads'),
    limits: config.limits,
    clock,
    usage: dataUsage(store),
  });
  return { app: testApp({ config, clock, store, uploads }), store, uploads, engine, clock, dir };
}

const init = (app, token, file) => as(app, token).post('/api/uploads').send(file);
const putChunk = (app, token, { id, index, bytes }) =>
  request(app)
    .put(`/api/uploads/${id}/chunks/${index}`)
    .set('Authorization', bearer(token))
    .set('Content-Type', 'application/octet-stream')
    .send(bytes);

/** Uploads a whole buffer in the server's chunk size, in the given order of chunk indexes. */
async function upload(app, token, { name, bytes, order }) {
  const started = await init(app, token, { name, size: bytes.length, kind: 'csv' });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const { uploadId, chunkBytes, chunks } = started.body;
  for (const index of order ?? [...Array(chunks).keys()]) {
    const part = bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes);
    const res = await putChunk(app, token, { id: uploadId, index, bytes: part });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return { uploadId, chunks };
}

/** Polls like the app does (slower, to stay under the per-person API rate limit). */
async function waitUntilBuilt(app, token, id) {
  for (let i = 0; i < 50; i += 1) {
    const res = await as(app, token).get(`/api/servers/${id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    if (res.body.blueprint.status !== 'building') return res.body.blueprint;
    await new Promise((resolve) => setTimeout(resolve, 50 * Math.min(i + 1, 10)));
  }
  throw new Error('build did not finish');
}

function ordersCsv(rows) {
  const lines = ['order_id,customer,amount,placed_on'];
  for (let i = 1; i <= rows; i += 1) {
    lines.push(
      `O-${i},Customer ${i % 97},${(i % 500) + 0.5},2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
    );
  }
  return Buffer.from(`${lines.join('\n')}\n`);
}

test('chunks in any order build a server in the background that answers over MCP', async () => {
  const { app } = setup({ uploadChunkBytes: 64 * 1024 });
  const bytes = ordersCsv(4_000);
  const { uploadId, chunks } = await upload(app, 'tok-owner', {
    name: 'orders.csv',
    bytes,
    order: [2, 0, 1],
  });
  assert.equal(chunks, 3);
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Big Orders', goals: ['sales'], uploads: [{ uploadId }] });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  assert.equal(created.body.status, 'building');
  assert.equal(created.headers.location, `/api/servers/${created.body.id}`);
  const id = created.body.id;

  const listed = await as(app, 'tok-owner').get('/api/me/servers');
  assert.ok(['building', 'ready'].includes(listed.body.servers.find((s) => s.id === id).status));

  const built = await waitUntilBuilt(app, 'tok-owner', id);
  assert.equal(built.status, 'ready', built.error);
  assert.equal(built.progress, null);
  assert.equal(built.datasets[0].rows, 4_000);

  const key = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/keys`)
    .send({ label: 'check', scope: 'editor' });
  const call = await request(app)
    .post(`/mcp/${id}`)
    .set('Authorization', `Bearer ${key.body.secret}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'aggregate_orders', arguments: { metric: 'count' } },
    });
  assert.equal(call.status, 200);
  assert.equal(call.body.result.isError, undefined, JSON.stringify(call.body));
  assert.equal(call.body.result.structuredContent.data[0].value, 4_000);

  const again = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Twice', uploads: [{ uploadId }] });
  assert.equal(again.status, 404, 'an upload is used once, then deleted');
});

test('uploads belong to their owner and are checked chunk by chunk', async () => {
  const { app } = setup({ uploadChunkBytes: 16 });
  const bytes = Buffer.from('id,name\n1,Asha\n2,Ravi\n3,Meera\n');
  const started = await init(app, 'tok-owner', {
    name: 'people.csv',
    size: bytes.length,
    kind: 'csv',
  });
  const { uploadId, chunks } = started.body;
  assert.equal(chunks, 2);

  assert.equal(
    (await putChunk(app, 'tok-stranger', { id: uploadId, index: 0, bytes: bytes.subarray(0, 16) }))
      .status,
    404,
  );
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 2, bytes: bytes.subarray(0, 16) }))
      .status,
    400,
  );
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 'x', bytes: bytes.subarray(0, 16) }))
      .status,
    400,
  );
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 0, bytes: bytes.subarray(0, 17) }))
      .status,
    413,
  );
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 0, bytes: bytes.subarray(0, 10) }))
      .status,
    400,
  );
  const binary = Buffer.alloc(16, 0);
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 0, bytes: binary })).status,
    400,
  );
  const json = await request(app)
    .put(`/api/uploads/${uploadId}/chunks/0`)
    .set('Authorization', bearer('tok-owner'))
    .send({ not: 'bytes' });
  assert.equal(json.status, 400);

  const first = await putChunk(app, 'tok-owner', {
    id: uploadId,
    index: 0,
    bytes: bytes.subarray(0, 16),
  });
  assert.deepEqual(first.body, { received: 1, chunks: 2 });
  const incomplete = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Too soon', uploads: [{ uploadId }] });
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.body.error.message, /not fully uploaded \(1 of 2 parts\)/);

  const strangerCreate = await as(app, 'tok-stranger')
    .post('/api/servers')
    .send({ name: 'Not mine', uploads: [{ uploadId }] });
  assert.equal(strangerCreate.status, 404);
  assert.equal((await as(app, 'tok-stranger').delete(`/api/uploads/${uploadId}`)).status, 404);
  assert.equal((await as(app, 'tok-owner').delete(`/api/uploads/${uploadId}`)).status, 204);
  assert.equal(
    (await putChunk(app, 'tok-owner', { id: uploadId, index: 1, bytes: bytes.subarray(16) }))
      .status,
    404,
  );
});

test('file size caps: per file, per person (guests lower) and init validation', async () => {
  const { app } = setup({
    maxTableBytes: 1_000,
    maxTableBytesGuest: 200,
    maxUploadBytesPerGuest: 300,
    maxUploadBytesPerUser: 1_500,
  });
  const file = (size, name = 'orders.csv') => ({ name, size, kind: 'csv' });
  assert.equal((await init(app, 'tok-owner', file(1_001))).status, 413);
  const guestBig = await init(app, 'tok-guest', file(201));
  assert.equal(guestBig.status, 413);
  assert.match(guestBig.body.error.message, /Guests can upload files up to .*Sign in with Google/);
  assert.equal((await init(app, 'tok-guest', file(200))).status, 201);
  const guestTotal = await init(app, 'tok-guest', file(200));
  assert.equal(guestTotal.status, 409, 'two 200-byte files pass the 300-byte guest total');
  assert.equal((await init(app, 'tok-owner', file(1_000))).status, 201);
  assert.equal((await init(app, 'tok-owner', file(600))).status, 409);
  assert.equal((await init(app, 'tok-owner', file(10, '***'))).status, 400);
  assert.equal((await init(app, 'tok-owner', { name: 'a.csv', size: 0, kind: 'csv' })).status, 400);
  assert.equal(
    (await init(app, 'tok-owner', { name: 'a.xlsx', size: 5, kind: 'xlsx' })).status,
    400,
  );
  assert.equal((await request(app).post('/api/uploads').send(file(10))).status, 401);
});

test('stale uploads and leftover folders are swept', async () => {
  const { app, uploads, clock, dir } = setup();
  const started = await init(app, 'tok-owner', { name: 'late.csv', size: 10, kind: 'csv' });
  const folder = join(dir, 'uploads', started.body.uploadId);
  assert.ok(existsSync(folder));
  assert.equal(await uploads.sweep(), 0);
  clock.advance(LIMITS.uploadTtlMs + 1);
  assert.equal(await uploads.sweep(), 1);
  assert.ok(!existsSync(folder));
  assert.equal(
    (
      await putChunk(app, 'tok-owner', {
        id: started.body.uploadId,
        index: 0,
        bytes: Buffer.from('id\n1\n2\n3\n4'),
      })
    ).status,
    404,
  );
  assert.deepEqual(await readdir(join(dir, 'uploads')), []);
});

test('a bad file fails the build with a clear message; deleting a server removes its data', async () => {
  const { app, store, dir } = setup();
  const bad = Buffer.from('id,amount\n1,10\n2,20,extra\n');
  const { uploadId } = await upload(app, 'tok-owner', { name: 'orders.csv', bytes: bad });
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Broken', uploads: [{ uploadId }] });
  const failed = await waitUntilBuilt(app, 'tok-owner', created.body.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Table "orders": Invalid CSV/);
  assert.deepEqual(await readdir(join(dir, 'uploads')), [], 'upload deleted after the build');

  const good = await upload(app, 'tok-owner', { name: 'orders.csv', bytes: ordersCsv(50) });
  const made = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Good', uploads: [{ uploadId: good.uploadId, name: 'sales' }] });
  const ready = await waitUntilBuilt(app, 'tok-owner', made.body.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.datasets[0].name, 'sales');
  const dataFolder = join(dir, 'data', made.body.id);
  assert.ok(existsSync(join(dataFolder, 'data.duckdb')));
  assert.equal(store.get(made.body.id).dataBytes, ordersCsv(50).length);
  assert.equal((await as(app, 'tok-owner').delete(`/api/servers/${made.body.id}`)).status, 204);
  await store.flush();
  assert.ok(!existsSync(dataFolder));
});

test('a ~20 MB CSV goes through in 8 MiB chunks', async () => {
  const { app } = setup();
  const bytes = ordersCsv(540_000);
  assert.ok(bytes.length > 20 * 1000 * 1000, `${bytes.length} bytes`);
  const { uploadId, chunks } = await upload(app, 'tok-owner', { name: 'orders.csv', bytes });
  assert.equal(chunks, Math.ceil(bytes.length / LIMITS.uploadChunkBytes));
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({ name: 'Twenty MB', goals: ['sales'], uploads: [{ uploadId }] });
  const built = await waitUntilBuilt(app, 'tok-owner', created.body.id);
  assert.equal(built.status, 'ready', built.error);
  const orders = built.datasets.find((d) => d.name === 'orders');
  assert.equal(orders.rows, 540_000);
});
