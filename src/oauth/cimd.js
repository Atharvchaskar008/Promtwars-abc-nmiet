import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { parseRegistration } from './register.js';
import { guardedLookup, systemResolveDns, urlProblem } from './ssrf.js';
import { addClient } from './store.js';

const HOUR = 60 * 60_000;
export const CIMD_LIMITS = Object.freeze({ timeoutMs: 5_000, maxBytes: 10 * 1024, cacheMs: HOUR });

/**
 * Whether a client_id is a Client ID Metadata Document URL: https with a path.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isMetadataDocumentUrl(value) {
  if (typeof value !== 'string' || value.length > 2_000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.pathname.length > 1 && !url.hash;
  } catch {
    return false;
  }
}

/**
 * Default fetcher: one HTTPS GET with no redirects, the connect-time SSRF guard and a timeout.
 * Returns a WHATWG Response so tests can inject plain `new Response(…)` values instead.
 * @param {string} url
 * @param {{ resolveDns: Function, timeoutMs: number }} options
 * @returns {Promise<Response>}
 */
export function guardedFetch(url, { resolveDns, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'AgentCraft-OAuth' },
        lookup: guardedLookup(resolveDns),
        timeout: timeoutMs,
      },
      (res) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (typeof value === 'string') headers.set(name, value);
        }
        const body = res.statusCode === 204 || res.statusCode === 304 ? null : Readable.toWeb(res);
        resolve(new Response(body, { status: res.statusCode, headers }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** Reads at most `maxBytes` of a response body; null when it is larger. */
async function readCapped(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) return null;
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Fetches and validates a client's metadata document. The document's `client_id` must equal
 * its URL, and its redirect URIs follow the same rules as registration.
 * @param {string} url
 * @param {{ fetchImpl?: Function, resolveDns?: Function, timeoutMs?: number, maxBytes?: number }} [deps]
 * @returns {Promise<{ ok: true, metadata: object } | { ok: false, reason: string }>}
 */
export async function fetchClientMetadata(url, deps = {}) {
  const { resolveDns = systemResolveDns, timeoutMs = CIMD_LIMITS.timeoutMs } = deps;
  const { maxBytes = CIMD_LIMITS.maxBytes } = deps;
  const fetchImpl = deps.fetchImpl ?? guardedFetch;
  const problem = await urlProblem(url, resolveDns);
  if (problem) return { ok: false, reason: `The app's metadata URL ${problem}.` };
  let response;
  try {
    response = await fetchImpl(url, {
      resolveDns,
      timeoutMs,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, reason: 'The app’s metadata document could not be fetched.' };
  }
  if (response.status !== 200) {
    return {
      ok: false,
      reason:
        response.status >= 300 && response.status < 400
          ? 'The app’s metadata URL redirects; redirects are not followed.'
          : `The app’s metadata URL answered ${response.status}.`,
    };
  }
  const text = await readCapped(response, maxBytes).catch(() => null);
  if (text === null) {
    return { ok: false, reason: 'The app’s metadata document is too large or unreadable.' };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'The app’s metadata document is not JSON.' };
  }
  if (doc?.client_id !== url) {
    return { ok: false, reason: 'The app’s metadata document names a different client_id.' };
  }
  const method = doc.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') {
    return {
      ok: false,
      reason: 'Only public apps (token_endpoint_auth_method "none") are supported.',
    };
  }
  const parsed = parseRegistration(doc);
  if (!parsed.ok) {
    return { ok: false, reason: `The app’s metadata is invalid: ${parsed.description}.` };
  }
  return { ok: true, metadata: parsed.metadata };
}

/**
 * Resolves a URL client_id to a client record, fetching its document at most once an hour.
 * A stale cached record is replaced; a failed refresh keeps nothing.
 * @param {object} server
 * @param {string} url
 * @param {{ now: number, limits: object, fetchImpl?: Function, resolveDns?: Function }} options
 * @returns {Promise<{ ok: true, client: object } | { ok: false, reason: string }>}
 */
export async function resolveMetadataClient(server, url, { now, limits, ...deps }) {
  const cached = server.oauth.clients.get(url);
  if (cached && cached.fetchedAt + CIMD_LIMITS.cacheMs > now) return { ok: true, client: cached };
  const result = await fetchClientMetadata(url, deps);
  if (!result.ok) return result;
  server.oauth.clients.delete(url);
  const client = addClient(
    server,
    { ...result.metadata, metadataUrl: url, fetchedAt: now },
    { now, limits, clientId: url },
  );
  return client
    ? { ok: true, client }
    : { ok: false, reason: 'This server has too many connected apps.' };
}
