import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { dataUsage, startupSummary } from '../../src/app.js';
import { LIMITS } from '../../src/config.js';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { createLogger } from '../../src/logger.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { createUploadStore } from '../../src/store/uploads.js';
import { as } from '../helpers/api.js';
import { bearer } from '../helpers/auth.js';
import { testApp, testClock, testConfig } from '../helpers/setup.js';

const root = await mkdtemp(join(tmpdir(), 'agentcraft-logs-test-'));
const engine = createDataEngine({ dataDir: join(root, 'data'), threads: 1 });
after(async () => {
  await engine.close();
  await rm(root, { recursive: true, force: true });
});

/** An app whose log lines are kept, parsed, for the test to read. */
function setup() {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const config = { ...testConfig(), limits: { ...LIMITS, uploadChunkBytes: 64 * 1024 } };
  const clock = testClock();
  const store = createMemoryStore({ clock, engine, limits: config.limits });
  const uploads = createUploadStore({
    dir: join(root, 'uploads'),
    limits: config.limits,
    clock,
    usage: dataUsage(store),
  });
  const app = testApp({ config, clock, store, uploads, logger });
  const skip = new Set(['request', 'library notice']);
  const entries = () => lines.map((line) => JSON.parse(line)).filter((e) => !skip.has(e.msg));
  return { app, lines, entries };
}

const PERSONAL = [
  'ravi.kumar@acme.in',
  '9876543210',
  'Ravi Kumar',
  'owner@acme.example',
  'uid-owner',
];
const CSV = [
  'customer_id,full_name,email,phone,city',
  'C-1,Ravi Kumar,ravi.kumar@acme.in,9876543210,Pune',
  'C-2,Asha Rao,asha.rao@acme.in,9123456780,Mumbai',
].join('\n');

const assertNoPersonalData = (lines) => {
  const all = lines.join('\n');
  for (const value of PERSONAL) assert.ok(!all.includes(value), `log contains ${value}`);
};

test('start-up summary names the engine, database and limits, never secrets', () => {
  const config = testConfig({ DATABASE_URL: 'postgresql://user:secret-pass@db.example/neondb' });
  const summary = startupSummary(config, 3);
  assert.deepEqual(summary, {
    port: 8080,
    baseUrl: 'http://localhost:8080',
    engine: 'duckdb',
    database: true,
    dataDir: false,
    demos: 3,
    gemini: false,
    geminiModel: 'gemini-flash-lite-latest',
    geminiKey: null,
    maxTableBytes: LIMITS.maxTableBytes,
    maxRows: LIMITS.maxRows,
  });
  assert.ok(!JSON.stringify(summary).includes('secret-pass'));
  assert.equal(startupSummary(testConfig(), 0).database, false);
  const withKey = startupSummary(testConfig({ GEMINI_API_KEY: 'AQ.test-key-not-real-0123' }), 0);
  assert.deepEqual([withKey.gemini, withKey.geminiKey], [true, 'AQ.… (25 chars)']);
  assert.ok(!JSON.stringify(withKey).includes('test-key-not-real'), 'never the key itself');
});

test('creating and configuring servers logs ids and counts only', async () => {
  const { app, lines, entries } = setup();
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({
      name: 'Pune Customers',
      goals: ['customers'],
      tables: [{ name: 'customers', format: 'csv', content: CSV }],
    });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.server.id;

  const preset = await as(app, 'tok-owner').post('/api/servers/from-preset/glow');
  assert.equal(preset.status, 201);

  const change = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/configure`)
    .send({ instruction: 'add ravi.kumar@acme.in as editor' });
  assert.equal(change.status, 200, JSON.stringify(change.body));

  const [made, copied, proposal] = entries();
  assert.deepEqual(
    { msg: made.msg, id: made.id, mode: made.mode, datasets: made.datasets, source: made.source },
    { msg: 'server created', id, mode: 'private', datasets: 1, source: 'tables' },
  );
  assert.ok(made.tools > 0);
  assert.equal(copied.msg, 'server created');
  assert.equal(copied.source, 'preset');
  assert.equal(copied.datasets, 4);
  assert.equal(proposal.msg, 'configure proposal');
  assert.equal(proposal.id, id);
  assert.equal(proposal.members, 1);
  assert.equal(proposal.source, 'rules');
  assertNoPersonalData(lines);
});

test('chunked uploads log start, completion and the finished build', async () => {
  const { app, lines, entries } = setup();
  const bytes = Buffer.from(`${CSV}\n`);
  const started = await as(app, 'tok-owner')
    .post('/api/uploads')
    .send({ name: 'customers.csv', size: bytes.length, kind: 'csv' });
  assert.equal(started.status, 201);
  const chunk = await request(app)
    .put(`/api/uploads/${started.body.uploadId}/chunks/0`)
    .set('Authorization', bearer('tok-owner'))
    .set('Content-Type', 'application/octet-stream')
    .send(bytes);
  assert.equal(chunk.status, 200);
  const created = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({
      name: 'Customers',
      goals: ['customers'],
      uploads: [{ uploadId: started.body.uploadId }],
    });
  assert.equal(created.status, 202);
  for (let i = 0; i < 50 && !entries().some((e) => e.msg === 'server built from uploads'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  const byMsg = Object.fromEntries(entries().map((e) => [e.msg, e]));
  assert.deepEqual(byMsg['upload started'].bytes, bytes.length);
  assert.equal(byMsg['upload started'].chunks, 1);
  assert.equal(byMsg['upload complete'].chunks, 1);
  assert.equal(byMsg['server build started'].id, created.body.id);
  assert.equal(byMsg['server build started'].files, 1);
  const built = byMsg['server built from uploads'];
  assert.equal(built.id, created.body.id);
  assert.equal(built.datasets, 1);
  assert.equal(built.rows, 2);
  assert.ok(built.tools > 0);
  assertNoPersonalData(lines);
});
