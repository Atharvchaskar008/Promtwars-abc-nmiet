import { errors } from '../../src/errors.js';

/** Test identities, keyed by the fake ID token that signs them in. */
export const USERS = Object.freeze({
  'tok-owner': {
    uid: 'uid-owner',
    email: 'owner@acme.example',
    emailVerified: true,
    isGuest: false,
    name: 'Olivia Owner',
  },
  'tok-staff': {
    uid: 'uid-staff',
    email: 'staff@acme.example',
    emailVerified: true,
    isGuest: false,
    name: 'Sam Staff',
  },
  'tok-editor': {
    uid: 'uid-editor',
    email: 'editor@acme.example',
    emailVerified: true,
    isGuest: false,
    name: 'Eda Editor',
  },
  'tok-guest': { uid: 'uid-guest', email: null, emailVerified: false, isGuest: true, name: null },
  'tok-stranger': {
    uid: 'uid-stranger',
    email: 'stranger@elsewhere.example',
    emailVerified: true,
    isGuest: false,
    name: 'Stan Stranger',
  },
  // Same email as staff, but not verified: must never match a membership.
  'tok-unverified': {
    uid: 'uid-unverified',
    email: 'staff@acme.example',
    emailVerified: false,
    isGuest: false,
    name: 'Una Unverified',
  },
});

/**
 * Fake Firebase verifier: maps fixture tokens to identities, rejects anything else.
 * @param {string} token
 */
export async function fakeVerifyIdToken(token) {
  const user = USERS[token];
  if (!user) throw errors.unauthorized('Sign-in expired or invalid');
  return { ...user };
}

/** `Authorization` header value for a fixture token. */
export const bearer = (token) => `Bearer ${token}`;
