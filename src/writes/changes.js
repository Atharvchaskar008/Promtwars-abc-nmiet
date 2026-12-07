import { randomBytes } from 'node:crypto';
import { LIMITS } from '../config.js';
import { datasetView, projectRow, sourceOf } from '../engine/fields.js';
import { singular } from '../engine/relations.js';
import { ToolError } from '../engine/tool-error.js';

/** Change ids: `chg_` + 24 base64url characters (18 random bytes). */
export const CHANGE_ID = /^chg_[A-Za-z0-9_-]{24}$/;
const MAX_PENDING = 200;

/**
 * A server's write state: proposals waiting for confirmation, and the log of applied changes.
 * @returns {{ pending: Map<string, object>, log: object[] }}
 */
export function createChangeState() {
  return { pending: new Map(), log: [] };
}

/** A new change id. */
export const newChangeId = () => `chg_${randomBytes(18).toString('base64url')}`;

/**
 * The connection making a change. Proposals are bound to it; undo is bound to the person.
 * @param {{ credential?: { id: string, uid: string } }} ctx
 */
export function requireCredential(ctx) {
  if (!ctx.credential?.id || !ctx.credential.uid) {
    throw new ToolError('Changes need a signed-in connection');
  }
  return ctx.credential;
}

/**
 * Stores a proposal for 10 minutes, bound to the proposing connection.
 * @param {{ changes: ReturnType<typeof createChangeState> }} server
 * @param {object} change
 * @param {{ now: number, actor: object, credential: object }} ctx
 * @returns {object} the stored proposal with its id and expiry
 */
export function savePending(server, change, ctx) {
  const credential = requireCredential(ctx);
  const { pending } = server.changes;
  for (const [id, entry] of pending) if (entry.expiresAt <= ctx.now) pending.delete(id);
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
  const entry = {
    id: newChangeId(),
    ...change,
    credentialId: credential.id,
    uid: credential.uid,
    actor: ctx.actor,
    createdAt: ctx.now,
    expiresAt: ctx.now + LIMITS.changeTtlMs,
  };
  pending.set(entry.id, entry);
  return entry;
}

/**
 * One line describing a change, e.g. "add complaint C-151" or "change status of lead L-0042".
 * @param {{ kind: string, op: string, dataset: string, key: unknown, changes?: object, undoOf?: string }} change
 */
export function describeChange(change) {
  const what = `${singular(change.dataset)} ${change.key}`;
  if (change.kind === 'undo') {
    return change.op === 'remove'
      ? `undo ${change.undoOf} by removing ${what}`
      : `undo ${change.undoOf} by restoring ${Object.keys(change.changes).join(', ')} of ${what}`;
  }
  return change.op === 'insert'
    ? `add ${what} to ${change.dataset}`
    : `change ${Object.keys(change.changes).join(', ')} of ${what}`;
}

/** A row as an editor would see it (restricted fields masked, hidden ones left out). */
export const editorView = (dataset, row) => projectRow(row, datasetView(dataset, 'editor'));

/**
 * The result of a proposal: a preview to show the person, and how to confirm it.
 * @param {object} dataset
 * @param {object} change stored proposal
 * @param {object} preview extra preview fields (`record`, `changes`)
 */
export function proposalResult(dataset, change, preview) {
  return {
    summary: `Proposed, not applied: ${describeChange(change)}. Show this preview to the user and call confirm_change with change_id ${change.id} only after they agree. It expires in 10 minutes.`,
    data: [
      {
        change_id: change.id,
        action: change.kind,
        dataset: dataset.name,
        key: change.key,
        ...preview,
        warnings: change.warnings,
        expires_at: new Date(change.expiresAt).toISOString(),
      },
    ],
    rowsMatched: 1,
    sources: [sourceOf(dataset)],
    maskedFields: datasetView(dataset, 'editor').maskedFields,
  };
}
