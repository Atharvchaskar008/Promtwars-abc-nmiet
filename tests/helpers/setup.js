import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { silentLogger } from '../../src/logger.js';
import { fakeVerifyIdToken } from './auth.js';

/** Fixed test time: 7 Dec 2026, 12:00 IST. */
export const FIXED_NOW = Date.parse('2026-12-07T06:30:00.000Z');

/**
 * A controllable clock for tests.
 * @param {number} [start]
 */
export function testClock(start = FIXED_NOW) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

/** Environment used by tests: no real secrets, fake Firebase values. */
export const TEST_ENV = Object.freeze({
  PORT: '8080',
  PUBLIC_BASE_URL: 'http://localhost:8080',
  KEY_PEPPER: 'test-pepper-0123456789-abcdefghijklmnopqrstuvwxyz',
  GEMINI_MODEL: 'gemini-flash-lite-latest',
  FIREBASE_PROJECT_ID: 'agentcraft-test',
  FIREBASE_API_KEY: 'test-browser-key',
  FIREBASE_AUTH_DOMAIN: 'agentcraft-test.firebaseapp.com',
  FIREBASE_APP_ID: '1:000000000000:web:test',
});

/**
 * Builds a test configuration.
 * @param {Record<string, string>} [overrides]
 */
export function testConfig(overrides = {}) {
  return loadConfig({ ...TEST_ENV, ...overrides });
}

/**
 * Builds an app with silent logging, a fixed clock and the fake Firebase verifier.
 * Extra deps override the defaults.
 * @param {object} [deps]
 */
export function testApp(deps = {}) {
  return createApp({
    config: testConfig(),
    logger: silentLogger,
    clock: testClock(),
    verifyIdToken: fakeVerifyIdToken,
    ...deps,
  });
}

/**
 * Latency budget for one tool call in tests. On the presets, SQL tools answer in about 5–50 ms;
 * the margin keeps the check stable while every test file runs at once, and an accidental
 * per-row query or full copy of a table would still blow it.
 */
export const TOOL_BUDGET_MS = 150;

/**
 * The fastest of a few warm runs, in milliseconds, so timing checks are not thrown off by
 * other test files running in parallel or by garbage collection.
 * @param {() => Promise<unknown>} work
 * @param {number} [runs]
 * @returns {Promise<number>}
 */
export async function fastestMs(work, runs = 5) {
  await work();
  let best = Infinity;
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    await work();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}
