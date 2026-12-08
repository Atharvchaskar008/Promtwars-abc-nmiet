// Turns a server into a JSON document for the control-plane database and back. Table rows are
// not in it (they stay in DuckDB on the data disk); keys and OAuth tokens are only ever stored
// as peppered hashes, as in memory. Derived state (the tool design, one-minute internal tokens)
// is rebuilt instead of stored.
import { createAuditLog } from '../access/audit.js';
import { LIMITS } from '../config.js';
import { attachTable } from '../engine/table-handle.js';
import { redesign } from './server-model.js';

/** Version of the document layout, for future migrations. */
export const DOC_VERSION = 1;

const OAUTH_MAPS = ['clients', 'requests', 'codes', 'grants', 'tokens'];

const SCALARS = [
  'id',
  'name',
  'purpose',
  'goals',
  'mode',
  'ownerUid',
  'ownerEmail',
  'ownerIsGuest',
  'system',
  'createdAt',
  'lastActivityAt',
  'version',
  'status',
  'error',
  'dataBytes',
  'relations',
  'documents',
  'settings',
];

const entries = (map) => [...map.entries()];

/**
 * Turns JSON-encoded Buffers (`{ type: 'Buffer', data: [...] }`, how secret hashes serialize)
 * back into Buffers, at any depth.
 * @param {unknown} value
 * @returns {unknown}
 */
export function reviveBuffers(value) {
  if (Array.isArray(value)) return value.map(reviveBuffers);
  if (value && typeof value === 'object') {
    if (value.type === 'Buffer' && Array.isArray(value.data) && Object.keys(value).length === 2) {
      return Buffer.from(value.data);
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveBuffers(v)]));
  }
  return value;
}

/**
 * A JSON-safe document with every lasting field of a server.
 * @param {object} server
 * @returns {object}
 */
export function serializeServer(server) {
  const doc = { docVersion: DOC_VERSION };
  for (const key of SCALARS) doc[key] = server[key] ?? null;
  doc.datasets = [...server.datasets.values()].map((dataset) => ({ ...dataset }));
  doc.members = entries(server.members);
  doc.keys = entries(server.keys);
  doc.oauth = Object.fromEntries(OAUTH_MAPS.map((name) => [name, entries(server.oauth[name])]));
  doc.changes = { pending: entries(server.changes.pending), log: server.changes.log };
  doc.audit = server.audit.snapshot();
  return JSON.parse(JSON.stringify(doc));
}

/**
 * Rebuilds a server from `serializeServer` output, attached to its tables in `engine`.
 * A server that was still building when it was saved can never finish: it comes back `failed`.
 * @param {object} doc
 * @param {{ engine: object, limits?: object }} options
 * @returns {object} server
 */
export function restoreServer(saved, { engine, limits = LIMITS }) {
  const doc = reviveBuffers(saved);
  const server = {};
  for (const key of SCALARS) server[key] = doc[key];
  server.status = doc.status ?? 'ready';
  server.progress = null;
  if (server.status === 'building') {
    server.status = 'failed';
    server.error = 'The host restarted while this server was loading. Upload the files again.';
  }
  server.datasets = new Map(
    doc.datasets.map((dataset) => [
      dataset.name,
      attachTable({ ...dataset }, { engine, serverId: doc.id }),
    ]),
  );
  server.members = new Map(doc.members);
  server.keys = new Map(doc.keys);
  server.oauth = Object.fromEntries(OAUTH_MAPS.map((name) => [name, new Map(doc.oauth[name])]));
  server.internalTokens = new Map();
  server.changes = { pending: new Map(doc.changes.pending), log: doc.changes.log };
  server.audit = createAuditLog({
    serverId: doc.id,
    createdAt: doc.createdAt,
    size: limits.auditRingSize,
    saved: doc.audit,
  });
  server.design = null;
  return redesign(server, limits);
}
