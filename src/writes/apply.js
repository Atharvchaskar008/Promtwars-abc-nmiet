import { recordByKey } from '../engine/executors/search.js';
import { sourceOf } from '../engine/fields.js';
import { keySql, quoteIdent, storageType } from '../engine/sql.js';
import { queueWrite, useTable } from '../engine/table-handle.js';
import { refreshProfileSql } from '../engine/tables.js';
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

/** Binds a typed value for a column of the given profiled type. */
const typedParam = (column) => `CAST(? AS ${storageType(column.type)})`;

async function writeRow(db, dataset, change, current) {
  const table = db.table(dataset.name);
  const columns = dataset.profile.columns;
  if (change.op === 'insert') {
    const row = { ...change.row };
    await db.run(
      `INSERT INTO ${table} (__row, ${columns.map((c) => quoteIdent(c.name)).join(', ')}) SELECT coalesce(max(__row), -1) + 1, ${columns.map(typedParam).join(', ')} FROM ${table}`,
      columns.map((c) => row[c.name] ?? null),
    );
    return { before: null, after: row };
  }
  if (change.op === 'update') {
    const fields = Object.keys(change.changes);
    const set = fields.map((name) => {
      const column = columns.find((c) => c.name === name);
      return `${quoteIdent(name)} = ${typedParam(column)}`;
    });
    await db.run(`UPDATE ${table} SET ${set.join(', ')} WHERE ${keySql(dataset)}`, [
      ...fields.map((f) => change.changes[f] ?? null),
      String(change.key).trim(),
    ]);
    return {
      before: Object.fromEntries(fields.map((f) => [f, current[f]])),
      after: { ...current, ...change.changes },
    };
  }
  await db.run(`DELETE FROM ${table} WHERE ${keySql(dataset)}`, [String(change.key).trim()]);
  return { before: { ...current }, after: null };
}

/**
 * Applies a change in one transaction, after every earlier write to the server: checks the
 * record still looks as the proposal saw it, writes the row, then refreshes the profile, adds
 * one to the versions and records a change-log entry and an audit entry.
 * @param {object} server
 * @param {object} change a validated proposal (`op`: insert, update or remove)
 * @param {{ now: number, today: string, actor: object, uid: string, credentialId?: string }} by
 * @returns {Promise<object>} the change-log entry
 */
export async function applyChange(server, change, by) {
  const dataset = server.datasets.get(change.dataset);
  if (!dataset?.editable) {
    throw new ToolError(`"${change.dataset}" is no longer editable. Nothing was changed.`);
  }
  return queueWrite(dataset, () => applyNow(server, dataset, change, by));
}

async function applyNow(server, dataset, change, { now, today, actor, uid, credentialId = null }) {
  const pk = dataset.profile.primaryKey;
  const { before, after } = await useTable(
    dataset,
    async (db) => {
      const current = await recordByKey(db, dataset, change.key);
      assertUnchanged(dataset, change, current);
      return writeRow(db, dataset, change, current);
    },
    { transaction: true },
  );
  dataset.version += 1;
  server.version += 1;
  await useTable(dataset, (db) => refreshProfileSql(db, dataset, today));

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
export async function confirmChange(server, { change_id: id }, ctx) {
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
  const entry = await applyChange(server, change, {
    now: ctx.now,
    today: ctx.today,
    actor: ctx.actor,
    uid: credential.uid,
    credentialId: credential.id,
  });
  const dataset = server.datasets.get(entry.dataset);
  const record = await useTable(dataset, (db) => recordByKey(db, dataset, entry.key));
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
