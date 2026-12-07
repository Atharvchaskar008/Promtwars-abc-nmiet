/** Hosts where plain http is allowed (native and CLI apps listening locally, RFC 8252). */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Schemes that can run code or read local files: never valid redirects. */
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

/** Private-use schemes must look like a reversed domain, e.g. `com.example.app:` (RFC 8252). */
const PRIVATE_USE_SCHEME = /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/;

export const MAX_REDIRECT_URI_CHARS = 2_000;

/**
 * Checks one redirect URI. Allowed: `https:` URLs, `http:` on loopback only, and
 * reverse-domain private-use schemes. Never fragments, embedded credentials or dangerous
 * schemes.
 * @param {unknown} value
 * @returns {string | null} why the URI is refused, or null when it is acceptable
 */
export function redirectUriProblem(value) {
  if (typeof value !== 'string' || value.length === 0) return 'must be a non-empty string';
  if (value.length > MAX_REDIRECT_URI_CHARS) return 'is longer than 2,000 characters';
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'is not an absolute URL';
  }
  if (value.includes('#')) return 'must not contain a fragment';
  if (url.username || url.password) return 'must not contain credentials';
  if (BLOCKED_SCHEMES.has(url.protocol)) return `must not use ${url.protocol}`;
  if (url.protocol === 'https:') return url.hostname ? null : 'needs a host';
  if (url.protocol === 'http:') {
    return LOOPBACK_HOSTS.has(url.hostname)
      ? null
      : 'may use http only on localhost, 127.0.0.1 or [::1]; use https';
  }
  if (PRIVATE_USE_SCHEME.test(url.protocol)) return null;
  return 'must use https, http on loopback, or a reverse-domain app scheme (com.example.app:/callback)';
}

/**
 * Whether a requested redirect URI matches a registered one: exactly, except that the port
 * of an http loopback URI may vary (native apps pick a free port at runtime, RFC 8252 7.3).
 * @param {string} registered
 * @param {string} requested
 * @returns {boolean}
 */
export function redirectMatches(registered, requested) {
  if (redirectUriProblem(requested)) return false;
  if (registered === requested) return true;
  const a = new URL(registered);
  const b = new URL(requested);
  return (
    a.protocol === 'http:' &&
    b.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(a.hostname) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}
