import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFirebaseVerifier, identityFromClaims } from '../../src/auth/firebase.js';
import { requireUser } from '../../src/auth/require-user.js';
import { testConfig } from '../helpers/setup.js';
import { fakeVerifyIdToken } from '../helpers/auth.js';

const claims = (extra = {}) => ({
  uid: 'u1',
  email: ' Asha@Acme.Example ',
  email_verified: true,
  name: 'Asha\nK',
  firebase: { sign_in_provider: 'google.com', identities: {} },
  ...extra,
});

test('claims become a clean identity', () => {
  assert.deepEqual(identityFromClaims(claims()), {
    uid: 'u1',
    email: 'asha@acme.example',
    emailVerified: true,
    isGuest: false,
    name: 'Asha K',
  });
  const guest = identityFromClaims({ uid: 'g', firebase: { sign_in_provider: 'anonymous' } });
  assert.deepEqual(guest, {
    uid: 'g',
    email: null,
    emailVerified: false,
    isGuest: true,
    name: null,
  });
  assert.equal(identityFromClaims(claims({ email_verified: 'true' })).emailVerified, false);
});

test('the real adapter maps every failure to 401 and needs only the project id', async () => {
  assert.equal(createFirebaseVerifier({ firebase: null }), null);
  const ok = createFirebaseVerifier(testConfig(), {
    auth: { verifyIdToken: async (token) => claims({ uid: token }) },
  });
  assert.equal((await ok('abc')).uid, 'abc');
  const failing = createFirebaseVerifier(testConfig(), {
    auth: {
      verifyIdToken: async () => {
        throw Object.assign(new Error('Firebase ID token has expired'), {
          code: 'auth/id-token-expired',
        });
      },
    },
  });
  await assert.rejects(failing('expired'), {
    status: 401,
    code: 'UNAUTHORIZED',
    message: 'Sign-in expired or invalid',
  });
  const real = createFirebaseVerifier(testConfig());
  assert.equal(typeof real, 'function');
  assert.equal(typeof createFirebaseVerifier(testConfig()), 'function', 'app is reused');
});

const run = async (middleware, header) => {
  const req = { get: (name) => (name === 'authorization' ? header : undefined) };
  return new Promise((resolve) => {
    middleware(req, {}, (error) => resolve({ error, user: req.user }));
  });
};

test('requireUser accepts Firebase tokens only', async () => {
  const auth = requireUser(fakeVerifyIdToken);
  const ok = await run(auth, 'Bearer tok-owner');
  assert.equal(ok.error, undefined);
  assert.equal(ok.user.uid, 'uid-owner');
  for (const header of [undefined, '', 'Basic abc', 'Bearer', 'Bearer a b']) {
    assert.equal((await run(auth, header)).error.status, 401, String(header));
  }
  const key = await run(auth, 'Bearer ack_abcdefghijklmnop');
  assert.match(key.error.message, /only on MCP URLs/);
  assert.equal((await run(auth, 'Bearer tok-unknown')).error.status, 401);
});

test('requireUser hides verifier crashes and reports missing configuration', async () => {
  const crashing = requireUser(async () => {
    throw new TypeError('network down');
  });
  const crashed = await run(crashing, 'Bearer x');
  assert.equal(crashed.error.status, 401);
  assert.equal(crashed.error.message, 'Sign-in expired or invalid');
  const off = await run(requireUser(null), 'Bearer tok-owner');
  assert.equal(off.error.status, 503);
  assert.equal(off.error.code, 'AUTH_NOT_CONFIGURED');
});
