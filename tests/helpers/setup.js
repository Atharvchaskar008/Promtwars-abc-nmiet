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
  GEMINI_MODEL: 'gemini-2.5-flash-lite',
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
