import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { errors } from '../errors.js';
import { plainText } from '../text.js';

const APP_NAME = 'agentcraft';

/**
 * The identity used across AgentCraft, from verified Firebase ID token claims.
 * Emails are lower-cased; a guest is an anonymous Firebase sign-in.
 * @param {import('firebase-admin/auth').DecodedIdToken} claims
 * @returns {{ uid: string, email: string | null, emailVerified: boolean, isGuest: boolean, name: string | null }}
 */
export function identityFromClaims(claims) {
  return {
    uid: claims.uid,
    email: typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null,
    emailVerified: claims.email_verified === true,
    isGuest: claims.firebase?.sign_in_provider === 'anonymous',
    name: typeof claims.name === 'string' ? plainText(claims.name, 80) : null,
  };
}

const firebaseAuth = (projectId) =>
  getAuth(getApps().find((app) => app.name === APP_NAME) ?? initializeApp({ projectId }, APP_NAME));

/**
 * Creates `verifyIdToken(idToken) -> identity` backed by Firebase Admin. Only the project id
 * is needed (public keys are fetched by the SDK); there is no service-account secret.
 * Every failure becomes 401 "Sign-in expired or invalid".
 * @param {{ firebase: { projectId: string } | null }} config
 * @param {{ auth?: { verifyIdToken(token: string): Promise<object> } }} [deps] injected for tests
 * @returns {((idToken: string) => Promise<ReturnType<typeof identityFromClaims>>) | null} null when Firebase is not configured
 */
export function createFirebaseVerifier(config, { auth } = {}) {
  if (!config.firebase) return null;
  const client = auth ?? firebaseAuth(config.firebase.projectId);
  return async (idToken) => {
    try {
      return identityFromClaims(await client.verifyIdToken(idToken));
    } catch {
      throw errors.unauthorized('Sign-in expired or invalid');
    }
  };
}
