import { LIMITS } from '../config.js';
import { recordByKey } from '../engine/executors/search.js';
import { useTable } from '../engine/table-handle.js';
import { ToolError } from '../engine/tool-error.js';
import { applyChange } from './apply.js';
import {
  editorView,
  newChangeId,
  proposalResult,
  requireCredential,
  savePending,
} from './changes.js';

/**
 * The change that reverses a logged one: an added record is removed; changed fields get
 * their old values back. The record must still look as the logged change left it.
 * @param {object} server
 * @param {object} entry change-log entry
 * @returns {object} a change ready to propose or apply
 */
export function reversalOf(server, entry) {
  if (entry.undoneBy) throw new ToolError(`${entry.id} was already undone by ${entry.undoneBy}`);
  if (entry.kind === 'undo') {
    throw new ToolError(`${entry.id} is itself an undo. Propose the change again instead.`);
  }
  const base = {
    kind: 'undo',
    undoOf: entry.id,
    dataset: entry.dataset,
    key: entry.key,
    warnings: [],
  };
  return entry.op === 'insert'
    ? { ...base, op: 'remove', row: entry.after }
    : { ...base, op: 'update', changes: entry.before, before: entry.after };
}

const findLogged = (server, id) => {
  const entry = server.changes.log.find((e) => e.id === id);
  if (!entry) throw new ToolError(`No applied change ${id}`);
  return entry;
};

/**
 * `undo_my_change`: proposes reversing the caller's own change from the last 24 hours. It
 * applies only through confirm_change, like any other proposal.
 * @param {object} server
 * @param {{ change_id: string }} args
 * @param {{ now: number, actor: object, credential: object }} ctx
 */
export async function undoMyChange(server, { change_id: id }, ctx) {
  const credential = requireCredential(ctx);
  const entry = findLogged(server, id);
  if (entry.uid !== credential.uid) {
    throw new ToolError(
      'You can only undo your own changes. Ask the server owner to undo this one.',
    );
  }
  if (ctx.now - entry.at > LIMITS.undoWindowMs) {
    throw new ToolError(`${id} is more than 24 hours old. Ask the server owner to undo it.`);
  }
  const dataset = server.datasets.get(entry.dataset);
  const current = dataset
    ? await useTable(dataset, (db) => recordByKey(db, dataset, entry.key))
    : null;
  const reversal = reversalOf(server, entry);
  const expected = reversal.op === 'remove' ? reversal.row : reversal.before;
  if (!current || Object.keys(expected).some((f) => current[f] !== expected[f])) {
    throw new ToolError(
      `The record changed after ${id}, so it can't be undone automatically. Ask the server owner.`,
    );
  }
  const change = savePending(server, reversal, ctx);
  return proposalResult(dataset, change, {
    record: editorView(dataset, current),
    ...(reversal.op === 'update' && {
      changes: Object.entries(reversal.changes).map(([field, to]) => ({
        field,
        from: current[field],
        to,
      })),
    }),
  });
}

/**
 * Owner undo from the dashboard: any change, any age, applied at once (the click is the
 * confirmation). Still refuses when the record changed afterwards.
 * @param {object} server
 * @param {string} id
 * @param {{ now: number, today: string, actor: object, uid: string }} by
 * @returns {Promise<object>} the new change-log entry
 */
export async function ownerUndo(server, id, by) {
  const entry = findLogged(server, id);
  return applyChange(server, { ...reversalOf(server, entry), id: newChangeId() }, by);
}
