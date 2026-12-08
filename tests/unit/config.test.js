import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BODY_LIMITS, LIMITS, RATE_LIMITS, loadConfig } from '../../src/config.js';
import { TEST_ENV } from '../helpers/setup.js';

test('loads defaults when optional values are empty', () => {
  const config = loadConfig({ PORT: '', GEMINI_API_KEY: '', FIREBASE_API_KEY: '' });
  assert.equal(config.port, 8080);
  assert.equal(config.publicBaseUrl, 'http://localhost:8080');
  assert.equal(config.gemini.apiKey, null);
  assert.equal(config.gemini.model, 'gemini-flash-lite-latest');
  assert.equal(config.gemini.baseUrl, null);
  assert.equal(config.firebase, null);
  assert.equal(config.pepperIsEphemeral, true);
  assert.ok(config.keyPepper.length >= 32);
});

test('builds Firebase config only when all four values are present', () => {
  assert.deepEqual(loadConfig(TEST_ENV).firebase, {
    projectId: 'agentcraft-test',
    apiKey: 'test-browser-key',
    authDomain: 'agentcraft-test.firebaseapp.com',
    appId: '1:000000000000:web:test',
  });
  assert.equal(loadConfig({ ...TEST_ENV, FIREBASE_APP_ID: '' }).firebase, null);
});

test('strips trailing slashes from the public base URL', () => {
  const config = loadConfig({ PUBLIC_BASE_URL: 'https://agentcraft.example.com///' });
  assert.equal(config.publicBaseUrl, 'https://agentcraft.example.com');
});

test('on Render the service URL is the default base URL; PUBLIC_BASE_URL wins', () => {
  const render = 'https://agentcraft.onrender.com';
  assert.equal(loadConfig({ RENDER_EXTERNAL_URL: render }).publicBaseUrl, render);
  assert.equal(
    loadConfig({ RENDER_EXTERNAL_URL: render, PUBLIC_BASE_URL: 'https://mcp.acme.example/' })
      .publicBaseUrl,
    'https://mcp.acme.example',
  );
  assert.equal(loadConfig({ RENDER_EXTERNAL_URL: '' }).publicBaseUrl, 'http://localhost:8080');
  assert.throws(() => loadConfig({ RENDER_EXTERNAL_URL: 'not a url' }), /RENDER_EXTERNAL_URL/);
});

test('rejects invalid values and names the variable, not the value', () => {
  assert.throws(() => loadConfig({ PORT: '99999' }), /Invalid configuration for: PORT/);
  assert.throws(
    () => loadConfig({ KEY_PEPPER: 'too-short-secret' }),
    (error) => error.message.includes('KEY_PEPPER') && !error.message.includes('too-short-secret'),
  );
  assert.throws(() => loadConfig({ PUBLIC_BASE_URL: 'ftp://example.com' }), /PUBLIC_BASE_URL/);
});

test('a pasted Gemini key is cleaned of quotes, spaces, invisible characters and its name', () => {
  const key = 'AQ.Ab8-test_key.not-real-0123456789';
  for (const pasted of [
    key,
    `"${key}"`,
    `'${key}'`,
    `  ${key}\r\n`,
    `GEMINI_API_KEY=${key}`,
    `GEMINI_API_KEY="${key}"`,
    `export GEMINI_API_KEY=${key}`,
    `\u200B${key}\uFEFF`,
    `${key.slice(0, 10)}\u00A0${key.slice(10)}`,
  ]) {
    assert.equal(loadConfig({ GEMINI_API_KEY: pasted }).gemini.apiKey, key, JSON.stringify(pasted));
  }
  assert.equal(loadConfig({ GEMINI_API_KEY: '""' }).gemini.apiKey, null);
  assert.equal(loadConfig({}).gemini.apiKey, null);
});

test('a Gemini relay must be HTTPS and loses its trailing slash', () => {
  const { gemini } = loadConfig({ GEMINI_BASE_URL: 'https://relay.example.com/' });
  assert.equal(gemini.baseUrl, 'https://relay.example.com');
  assert.equal(loadConfig({ GEMINI_BASE_URL: '  ' }).gemini.baseUrl, null);
});

test('exposes frozen limits sized for large files', () => {
  const MIB = 1024 * 1024;
  assert.equal(LIMITS.maxRows, 50_000_000);
  assert.equal(LIMITS.maxColumns, 100);
  assert.equal(LIMITS.maxTables, 5);
  assert.equal(LIMITS.maxTableBytes, 1024 * MIB);
  assert.equal(LIMITS.maxTableBytesGuest, 200 * MIB);
  assert.equal(LIMITS.maxUploadBytesPerUser, 2048 * MIB);
  assert.equal(LIMITS.maxUploadBytesPerGuest, 300 * MIB);
  assert.equal(LIMITS.maxDataBytesGlobal, 8192 * MIB);
  assert.equal(LIMITS.uploadChunkBytes, 8 * MIB);
  assert.ok(LIMITS.maxChunkBytes > LIMITS.uploadChunkBytes);
  assert.equal(LIMITS.uploadTtlMs, 60 * 60_000);
  assert.equal(LIMITS.maxInlineTableBytes, 2 * MIB);
  assert.equal(BODY_LIMITS.chunk, '10mb');
  assert.deepEqual(RATE_LIMITS.uploadChunk, { windowMs: 60_000, limit: 600 });
  assert.deepEqual(RATE_LIMITS.uploadInit, { windowMs: 60_000, limit: 20 });
  assert.ok(Object.isFrozen(LIMITS));
});

test('table engine settings default to memory, 256MB and two threads', () => {
  assert.deepEqual(loadConfig({}).engine, { dataDir: null, memoryLimit: '256MB', threads: 2 });
  assert.deepEqual(
    loadConfig({ DATA_DIR: '/var/data', DUCKDB_MEMORY_LIMIT: '1GB', DUCKDB_THREADS: '4' }).engine,
    { dataDir: '/var/data', memoryLimit: '1GB', threads: 4 },
  );
  assert.throws(() => loadConfig({ DUCKDB_MEMORY_LIMIT: 'lots' }), /DUCKDB_MEMORY_LIMIT/);
  assert.throws(() => loadConfig({ GEMINI_BASE_URL: 'http://relay.example' }), /GEMINI_BASE_URL/);
  assert.throws(() => loadConfig({ DUCKDB_THREADS: '0' }), /DUCKDB_THREADS/);
});
