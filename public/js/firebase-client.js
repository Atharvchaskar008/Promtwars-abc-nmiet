// Browser sign-in for AgentCraft pages. Loads the Firebase web config from /api/config (never
// hard-coded) and the Firebase SDK from gstatic on first use. Exposes small helpers so pages
// never touch tokens directly.
const SDK = 'https://www.gstatic.com/firebasejs/13.4.0';

let firebasePromise;

/**
 * Loads Firebase Auth once. Resolves to null when sign-in is not configured on this server.
 * @returns {Promise<{ auth: object, sdk: object } | null>}
 */
export function loadFirebase() {
  firebasePromise ??= (async () => {
    const response = await fetch('/api/config', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Could not load the sign-in settings.');
    const { firebase } = await response.json();
    if (!firebase) return null;
    const [{ initializeApp }, sdk] = await Promise.all([
      import(`${SDK}/firebase-app.js`),
      import(`${SDK}/firebase-auth.js`),
    ]);
    return { auth: sdk.getAuth(initializeApp(firebase)), sdk };
  })();
  return firebasePromise;
}

/**
 * Calls `callback(user)` now and whenever the signed-in person changes. `user` is null when
 * signed out; `callback(null, 'unavailable')` means sign-in is not configured.
 * @param {(user: object | null, reason?: string) => void} callback
 */
export async function onUserChange(callback) {
  const firebase = await loadFirebase();
  if (!firebase) return callback(null, 'unavailable');
  return firebase.sdk.onAuthStateChanged(firebase.auth, callback);
}

/** Opens the Google sign-in popup. */
export async function signInWithGoogle() {
  const firebase = await loadFirebase();
  if (!firebase) throw new Error('Sign-in is not set up on this server.');
  return firebase.sdk.signInWithPopup(firebase.auth, new firebase.sdk.GoogleAuthProvider());
}

/** Signs in as a guest (anonymous account kept by this browser). */
export async function signInAsGuest() {
  const firebase = await loadFirebase();
  if (!firebase) throw new Error('Sign-in is not set up on this server.');
  return firebase.sdk.signInAnonymously(firebase.auth);
}

/** Signs out of this browser. */
export async function signOutUser() {
  const firebase = await loadFirebase();
  if (firebase) await firebase.sdk.signOut(firebase.auth);
}

/** A display name for a signed-in Firebase user. */
export function describeUser(user) {
  if (!user) return 'Not signed in';
  return user.isAnonymous
    ? 'Guest (this browser only)'
    : (user.email ?? user.displayName ?? 'Signed in');
}

/**
 * JSON request to AgentCraft. Sends the Firebase ID token when `signedIn` is true.
 * Throws an Error carrying the server's message on failure.
 * @param {string} path
 * @param {{ method?: string, body?: unknown, signedIn?: boolean }} [options]
 */
export async function api(path, { method = 'GET', body, signedIn = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (signedIn) {
    const firebase = await loadFirebase();
    const user = firebase?.auth.currentUser;
    if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  }
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data?.error?.message ?? data?.error_description ?? `Request failed (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data;
}
