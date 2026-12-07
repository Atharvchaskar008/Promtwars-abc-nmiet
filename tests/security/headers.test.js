import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { securityHeaders } from '../../src/security.js';
import { testApp } from '../helpers/setup.js';

/** Splits a CSP header into `{ directive: [values] }`. */
const directives = (csp) =>
  Object.fromEntries(
    csp
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name, values];
      }),
  );

const CLOUDINARY = 'https://res.cloudinary.com';

test('the CSP allows exactly the sources the app needs, on every kind of response', async () => {
  const app = testApp();
  for (const path of ['/', '/healthz', '/api/config', '/api/no-such-route']) {
    const res = await request(app).get(path);
    const csp = directives(res.headers['content-security-policy']);
    assert.deepEqual(csp['default-src'], ["'self'"], path);
    assert.deepEqual(
      csp['script-src'],
      ["'self'", 'https://www.gstatic.com', 'https://apis.google.com'],
      path,
    );
    assert.deepEqual(csp['style-src'], ["'self'"]);
    assert.deepEqual(csp['font-src'], ["'self'"]);
    assert.deepEqual(csp['img-src'], [
      "'self'",
      'data:',
      'https://lh3.googleusercontent.com',
      CLOUDINARY,
    ]);
    assert.deepEqual(csp['media-src'], ["'self'", CLOUDINARY]);
    assert.deepEqual(csp['connect-src'], [
      "'self'",
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      'https://www.googleapis.com',
    ]);
    assert.deepEqual(csp['frame-src'], [
      'https://accounts.google.com',
      'https://agentcraft-test.firebaseapp.com',
    ]);
    assert.deepEqual(csp['object-src'], ["'none'"]);
    assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
    assert.deepEqual(csp['base-uri'], ["'self'"]);
    assert.deepEqual(csp['form-action'], ["'self'"]);
  }
});

test('the CSP never allows inline code, eval, wildcards or plain http', async () => {
  const res = await request(testApp()).get('/');
  const csp = directives(res.headers['content-security-policy']);
  for (const [name, values] of Object.entries(csp)) {
    for (const banned of ["'unsafe-inline'", "'unsafe-eval'", '*', 'http:', 'https:', 'data:']) {
      if (name === 'img-src' && banned === 'data:') continue;
      assert.ok(!values.includes(banned), `${name} must not allow ${banned}`);
    }
    assert.ok(!values.some((v) => v.startsWith('http://')), `${name} has an http source`);
  }
  for (const name of ['script-src', 'connect-src', 'default-src', 'frame-src']) {
    assert.ok(!csp[name].includes(CLOUDINARY), `Cloudinary may serve media, not ${name}`);
  }
});

test('other protective headers are set and the framework is not announced', async () => {
  const res = await request(testApp()).get('/healthz');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
  assert.match(res.headers['strict-transport-security'], /max-age=\d+/);
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('without a Firebase auth domain only Google sign-in may be framed', async () => {
  const app = express()
    .use(securityHeaders({ firebase: null }))
    .get('/', (req, res) => res.send('ok'));
  const csp = directives((await request(app).get('/')).headers['content-security-policy']);
  assert.deepEqual(csp['frame-src'], ['https://accounts.google.com']);
});
