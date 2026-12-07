import { sourceOf } from '../engine/fields.js';
import { refreshProfile } from '../engine/profile.js';
import { singular } from '../engine/relations.js';
import { ToolError } from '../engine/tool-error.js';
import { describeChange, editorView, requireCredential } from './changes.js';

/** Applied changes kept for the change log and undo. */
const MAX_LOG = 500;

const sameRow = (a, b) => Object.keys(b).every((field) => a[field] === b[field]);

/**
 * Throws when the record no longer looks the way the change expects (someone else changed it
 * since the proposal), so a confirmation never overwrites work it didn't see.
 */
function assertUnchanged(dataset, change, current) {
  const what = `${singular(dataset.name)} ${change.key}`;
  if (change.op === 'insert') {
    if (current) throw new ToolError(`${what} was added by someone else meanwhile. Propose again.`);
    return;
  }
  if (!current) throw new ToolError(`${what} no longer exists. Nothing was changed.`);
  const expected = change.op === 'remove' ? change.row : change.before;
  if (!sameRow(current, expected)) {
    throw new ToolError(
      `${what} changed since this was proposed. Nothing was changed; propose again.`,
    );
  }
}

/**
 * Applies a change: copy-on-write rows (so every cache keyed by the old rows is dropped), a
 * new key index, a refreshed profile, version + 1, a change-log entry and an audit entry.
 * @param {object} server
 * @param {object} change a validated proposal (`op`: insert, update or remove)
 * @param {{ now: number, today: string, actor: object, uid: string, credentialId?: string }} by
 * @returns {object} the change-log entry
 */
export function applyChange(server, change, { now, today, actor, uid, credentialId = null }) {
  const dataset = server.datasets.get(change.dataset);
  if (!dataset?.editable) {
    throw new ToolError(`"${change.dataset}" is no longer editable. Nothing was changed.`);
  }
  const pk = dataset.profile.primaryKey;
  const key = String(change.key);
  const current = dataset.keyIndex.get(key) ?? null;
  assertUnchanged(dataset, change, current);

  const keyIndex = new Map(dataset.keyIndex);
  let before = null;
  let after = null;
  if (change.op === 'insert') {
    after = { ...change.row };
    dataset.rows = [...dataset.rows, after];
    keyIndex.set(key, after);
  } else if (change.op === 'update') {
    after = { ...current, ...change.changes };
    before = Object.fromEntries(Object.keys(change.changes).map((f) => [f, current[f]]));
    dataset.rows = dataset.rows.map((row) => (row === current ? after : row));
    keyIndex.set(key, after);
  } else {
    before = { ...current };
    dataset.rows = dataset.rows.filter((row) => row !== current);
    keyIndex.delete(key);
  }
  dataset.keyIndex = keyIndex;
  dataset.version += 1;
  server.version += 1;
  refreshProfile(dataset, today);

  const entry = {
    id: change.id,
    kind: change.kind,
    op: change.op,
    dataset: dataset.name,
    key: after?.[pk] ?? before?.[pk] ?? change.key,
    changes: change.op === 'update' ? { ...change.changes } : null,
    before,
    after: change.op === 'update' ? { ...change.changes } : after,
    undoOf: change.undoOf ?? null,
    undoneBy: null,
    by: actor.label,
    uid,
    credentialId,
    at: now,
    version: dataset.version,
  };
  const { log } = server.changes;
  log.push(entry);
  if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  if (entry.undoOf) {
    const original = log.find((e) => e.id === entry.undoOf);
    if (original) original.undoneBy = entry.id;
  }
  server.audit.append({
    at: now,
    type: 'change_applied',
    actor,
    details: {
      changeId: entry.id,
      kind: entry.kind,
      dataset: entry.dataset,
      key: entry.key,
      fields: Object.keys(change.changes ?? change.row ?? {}),
      version: entry.version,
      ...(entry.undoOf && { undoOf: entry.undoOf }),
    },
  });
  return entry;
}

/**
 * `confirm_change`: applies a pending proposal. Only the connection that proposed it can
 * confirm it, once, within 10 minutes.
 * @param {object} server
 * @param {{ change_id: string }} args
 * @param {{ now: number, today: string, actor: object, credential: object }} ctx
 */
export function confirmChange(server, { change_id: id }, ctx) {
  const credential = requireCredential(ctx);
  const change = server.changes.pending.get(id);
  if (!change || change.expiresAt <= ctx.now) {
    throw new ToolError(
      `No pending change ${id}. Proposals expire after 10 minutes and can be confirmed once. Propose it again.`,
    );
  }
  if (change.credentialId !== credential.id) {
    throw new ToolError(
      'This change was proposed from another connection. Only that connection can confirm it.',
    );
  }
  server.changes.pending.delete(id);
  const entry = applyChange(server, change, {
    now: ctx.now,
    today: ctx.today,
    actor: ctx.actor,
    uid: credential.uid,
    credentialId: credential.id,
  });
  const dataset = server.datasets.get(entry.dataset);
  const record = dataset.keyIndex.get(String(entry.key));
  return {
    summary: `Applied: ${describeChange(change)}. ${dataset.name} is now at version ${dataset.version}. To reverse it within 24 hours, call undo_my_change with change_id ${entry.id}.`,
    data: [
      {
        change_id: entry.id,
        action: entry.kind,
        dataset: dataset.name,
        key: entry.key,
        version: dataset.version,
        record: record ? editorView(dataset, record) : null,
      },
    ],
    rowsMatched: 1,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}
