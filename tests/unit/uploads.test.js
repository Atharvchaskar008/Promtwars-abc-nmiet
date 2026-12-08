import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { LIMITS } from '../../src/config.js';
import { createDataEngine } from '../../src/engine/duckdb.js';
import { notReady, runTool } from '../../src/engine/envelope.js';
import { defineTool } from '../../src/engine/registry.js';
import { buildFromUploads } from '../../src/store/build-job.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { parseCreateInput } from '../../src/store/server-model.js';
import { createUploadStore, sizeLabel, sniffChunk } from '../../src/store/uploads.js';
import { silentLogger } from '../../src/logger.js';
import { testClock } from '../helpers/setup.js';

const root = await mkdtemp(join(tmpdir(), 'agentcraft-upload-unit-'));
const engine = createDataEngine({ threads: 1 });
after(async () => {
  await engine.close();
  await rm(root, { recursive: true, force: true });
});
const owner = { uid: 'u-1', isGuest: false };
let serial = 0;
const uploadStore = (extra = {}) =>
  createUploadStore({
    dir: join(root, `u-${(serial += 1)}`),
    limits: LIMITS,
    clock: testClock(),
    ...extra,
  });

test('the first chunk must look like the start of a CSV or JSON file', () => {
  assert.doesNotThrow(() => sniffChunk(Buffer.from('﻿id,name\n1,A'), 'csv'));
  assert.throws(() => sniffChunk(Buffer.from('\n\n  '), 'csv'), /empty/);
  assert.throws(() => sniffChunk(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]), 'csv'), /binary/);
  assert.doesNotThrow(() => sniffChunk(Buffer.from('  [{"a":1}]'), 'json'));
  assert.doesNotThrow(() => sniffChunk(Buffer.from('{"a":1}\n{"a":2}'), 'json'));
  assert.throws(() => sniffChunk(Buffer.from('a,b\n1,2'), 'json'), /does not start like JSON/);
  assert.equal(sizeLabel(200 * 1024 * 1024), '200 MB');
  assert.equal(sizeLabel(1024 * 1024 * 1024), '1 GB');
  assert.equal(sizeLabel(1.5 * 1024 * 1024 * 1024), '1.5 GB');
});

test('uploads are refused when the disk or the whole service is too full', async () => {
  const lowDisk = uploadStore({ freeBytes: async () => 15 });
  await assert.rejects(lowDisk.init(owner, { name: 'a.csv', size: 10, kind: 'csv' }), {
    status: 409,
    message: /disk space/,
  });
  const full = uploadStore({ usage: () => ({ mine: 0, all: LIMITS.maxDataBytesGlobal - 5 }) });
  await assert.rejects(full.init(owner, { name: 'a.csv', size: 10, kind: 'csv' }), {
    status: 409,
    message: /service is full/,
  });
  const store = uploadStore();
  const a = await store.init(owner, { name: 'a.csv', size: 10, kind: 'csv' });
  assert.equal(store.pendingBytes(), 10);
  assert.equal(store.pendingBytes('someone-else'), 0);
  await store.writeChunk(owner, a.uploadId, 0, Buffer.from('id\n1\n2\n3\n4'));
  assert.throws(() => store.claim(owner, [a.uploadId, a.uploadId]), /listed twice/);
  assert.equal(store.claim(owner, [a.uploadId]).length, 1);
  assert.equal(store.pendingBytes(), 0, 'claimed uploads count as server data instead');
  await assert.rejects(store.cancel(owner, a.uploadId), { status: 409 });
  assert.throws(() => store.claim(owner, ['not-an-id']), { status: 404 });
  store.start(60_000);
  store.start(60_000);
  store.stop();
  store.stop();
});

test('create input takes inline tables or uploads, not both and not neither', () => {
  const uploadId = 'a'.repeat(32);
  assert.equal(parseCreateInput({ name: 'Big', uploads: [{ uploadId }] }).uploads.length, 1);
  assert.throws(
    () => parseCreateInput({ name: 'None' }),
    (error) => error.details.some((d) => d.message === 'Upload at least one table'),
  );
  assert.throws(
    () =>
      parseCreateInput({
        name: 'Both',
        tables: [{ name: 'a.csv', content: 'id\n1\n' }],
        uploads: [{ uploadId }],
      }),
    (error) => error.details.some((d) => /not both/.test(d.message)),
  );
  assert.throws(() => parseCreateInput({ name: 'Bad', uploads: [{ uploadId: '../x' }] }));
});

test('tools on a server that is loading or failed answer with a clear tool error', async () => {
  assert.equal(notReady({}), null);
  assert.equal(notReady({ status: 'ready' }), null);
  assert.match(notReady({ status: 'building', progress: null }), /still loading its data\./);
  assert.match(
    notReady({ status: 'building', progress: { step: 'profiling', table: 'orders' } }),
    /still loading its data \(profiling orders\)/,
  );
  assert.match(
    notReady({ status: 'failed', error: 'Table "x": bad' }),
    /not available: Table "x": bad/,
  );
  assert.match(notReady({ status: 'data_missing' }), /Upload the files again/);
  const tool = defineTool({
    name: 'ping',
    title: 'Ping',
    description: 'Ping',
    reason: 'test',
    scope: 'public',
    family: 'about',
    inputSchema: z.object({}),
    run: () => ({ summary: 'pong', data: [] }),
  });
  const result = await runTool({ status: 'building' }, tool, {}, { scope: 'public' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /still loading/);
});

test('a server deleted while it builds leaves no data behind', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock, engine });
  const released = [];
  const uploads = { release: async (ids) => released.push(...ids) };
  const dir = join(root, 'deleted-while-building');
  const files = await (async () => {
    const real = uploadStore({ dir });
    const { uploadId } = await real.init(owner, { name: 'a.csv', size: 10, kind: 'csv' });
    await real.writeChunk(owner, uploadId, 0, Buffer.from('id\n1\n2\n3\n4'));
    return real.claim(owner, [uploadId]);
  })();
  const input = parseCreateInput({ name: 'Gone', uploads: [{ uploadId: files[0].id }] });
  const { server, done } = buildFromUploads(
    { store, uploads, clock, logger: silentLogger },
    input,
    files,
    { id: 's-gone', owner, now: clock.now(), limits: LIMITS, engine },
  );
  assert.equal(server.status, 'building');
  assert.equal(server.dataBytes, 10);
  store.delete(server.id);
  await done;
  await store.flush();
  assert.equal(await engine.exists('s-gone'), false);
  assert.deepEqual(released, [files[0].id]);
});
