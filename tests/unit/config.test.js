import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, LIMITS } from '../../src/config.js';
import { TEST_ENV } from '../helpers/setup.js';

test('loads defaults when optional values are empty', () => {
  const config = loadConfig({ PORT: '', GEMINI_API_KEY: '', FIREBASE_API_KEY: '' });
  assert.equal(config.port, 8080);
  assert.equal(config.publicBaseUrl, 'http://localhost:8080');
  assert.equal(config.gemini.apiKey, null);
  assert.equal(config.gemini.model, 'gemini-2.5-flash-lite');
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

test('exposes frozen limits', () => {
  assert.equal(LIMITS.maxRows, 20_000);
  assert.ok(Object.isFrozen(LIMITS));
});

test('table engine settings default to memory, 256MB and two threads', () => {
  assert.deepEqual(loadConfig({}).engine, { dataDir: null, memoryLimit: '256MB', threads: 2 });
  assert.deepEqual(
    loadConfig({ DATA_DIR: '/var/data', DUCKDB_MEMORY_LIMIT: '1GB', DUCKDB_THREADS: '4' }).engine,
    { dataDir: '/var/data', memoryLimit: '1GB', threads: 4 },
  );
  assert.throws(() => loadConfig({ DUCKDB_MEMORY_LIMIT: 'lots' }), /DUCKDB_MEMORY_LIMIT/);
  assert.throws(() => loadConfig({ DUCKDB_THREADS: '0' }), /DUCKDB_THREADS/);
});
