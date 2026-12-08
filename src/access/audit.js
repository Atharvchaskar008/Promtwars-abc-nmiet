import { createHash } from 'node:crypto';
import { LIMITS } from '../config.js';
import { fieldLevel } from '../engine/fields.js';
import { maskValue } from '../engine/pii.js';
import { isEmail, isPhone } from '../engine/types.js';

const MAX_TEXT = 60;
const MAX_ITEMS = 10;

/**
 * JSON with object keys sorted at every level, so equal entries always hash the same.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** Hash of an entry's content (everything except its own hash) chained to the previous hash. */
const entryHash = (prevHash, entry) =>
  sha256(prevHash + canonicalJson({ ...entry, hash: undefined }));

/**
 * A per-server, hash-chained audit log kept in a ring buffer. Each entry's hash covers the
 * previous hash, so editing, removing or reordering any retained entry breaks the chain.
 * `saved` (from `snapshot()`) continues a log after a restart; `verify()` then checks it again.
 * @param {{ serverId: string, createdAt: number, size?: number, saved?: { anchor: string, seq: number, entries: object[] } }} options
 */
export function createAuditLog({ serverId, createdAt, size = LIMITS.auditRingSize, saved }) {
  const entries = saved ? saved.entries.map((e) => ({ ...e })) : [];
  let anchor = saved?.anchor ?? sha256(`agentcraft-audit:${serverId}:${createdAt}`);
  let seq = saved?.seq ?? 0;
  let last = entries.at(-1)?.hash ?? anchor;
  return {
    /**
     * Appends an event and returns the stored entry.
     * @param {{ at: number, type: string, actor: object, details?: object }} event
     */
    append({ at, type, actor, details = {} }) {
      seq += 1;
      const entry = { seq, at: new Date(at).toISOString(), type, actor, details, prevHash: last };
      entry.hash = entryHash(last, entry);
      last = entry.hash;
      entries.push(entry);
      if (entries.length > size) anchor = entries.shift().hash;
      return entry;
    },

    /** Retained entries, oldest first. */
    entries: () => [...entries],

    /** Total events ever recorded (including ones that left the ring). */
    total: () => seq,

    /** Everything needed to continue this log elsewhere (JSON-safe). */
    snapshot: () => ({ anchor, seq, entries: entries.map((e) => ({ ...e })) }),

    /**
     * Recomputes the chain from the oldest retained entry.
     * @returns {{ valid: boolean, brokenAt: number | null }} brokenAt = index of the first bad entry
     */
    verify() {
      let prev = anchor;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry.prevHash !== prev || entryHash(prev, entry) !== entry.hash) {
          return { valid: false, brokenAt: i };
        }
        prev = entry.hash;
      }
      return { valid: true, brokenAt: null };
    },
  };
}

/**
 * Who did something, for audit entries: never secrets, only labels.
 * @param {{ uid: string, email: string | null, isGuest?: boolean }} user
 * @param {string} role
 */
export function actorFromUser(user, role) {
  return { kind: role === 'owner' ? 'owner' : 'member', label: user.email ?? 'guest owner' };
}

const restrictedNames = (server) => {
  const names = new Set();
  for (const dataset of server.datasets.values()) {
    for (const column of dataset.profile.columns) {
      const level = fieldLevel(dataset, column);
      if (level === 'restricted' || level === 'hidden') {
        names.add(column.name);
        names.add(`${dataset.name}.${column.name}`);
      }
    }
  }
  return names;
};

const summarize = (value, depth) => {
  if (typeof value === 'string') {
    if (isEmail(value)) return maskValue('email', value);
    if (isPhone(value)) return maskValue('phone', value);
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  }
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => summarize(v, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 2) return '[…]';
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, summarize(v, depth + 1)]));
  }
  return value;
};

/**
 * Tool arguments safe to keep in the audit log: values of restricted or hidden fields in
 * filters and in proposed records or changes are replaced, emails and phone numbers anywhere
 * are masked, long text is cut.
 * @param {object} server
 * @param {Record<string, unknown>} args
 * @returns {Record<string, unknown>}
 */
export function summarizeArgs(server, args) {
  const restricted = restrictedNames(server);
  const hide = (filters) =>
    Object.fromEntries(
      Object.entries(filters ?? {}).map(([k, v]) => [k, restricted.has(k) ? '[masked]' : v]),
    );
  const safe = { ...args };
  for (const key of ['filters', 'linked', 'record', 'changes']) {
    if (safe[key]) safe[key] = hide(safe[key]);
  }
  return summarize(safe, 0);
}
