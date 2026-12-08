import { Router } from 'express';
import { actorFromUser } from '../access/audit.js';
import { loadServer, requireOwner } from '../auth/roles.js';
import { APP } from '../config.js';
import { AppError, errors } from '../errors.js';
import { fieldLevel } from '../engine/fields.js';
import { maskValue } from '../engine/pii.js';
import { ToolError } from '../engine/tool-error.js';
import { todayIn } from '../time.js';
import { CHANGE_ID } from '../writes/changes.js';
import { ownerUndo } from '../writes/undo.js';

/** Field values as an editor sees them: restricted ones masked, hidden ones left out. */
function visibleValues(dataset, values) {
  if (!values) return null;
  const out = {};
  for (const [name, value] of Object.entries(values)) {
    const column = dataset?.profile.columns.find((c) => c.name === name);
    const level = column ? fieldLevel(dataset, column) : 'hidden';
    if (level === 'hidden') continue;
    out[name] = level === 'restricted' ? maskValue(column.personal?.kind ?? 'other', value) : value;
  }
  return out;
}

/** A change-log entry for the dashboard (no credential ids). */
function logView(server, entry) {
  const dataset = server.datasets.get(entry.dataset);
  return {
    id: entry.id,
    kind: entry.kind,
    dataset: entry.dataset,
    key: entry.key,
    before: visibleValues(dataset, entry.before),
    after: visibleValues(dataset, entry.after),
    by: entry.by,
    at: new Date(entry.at).toISOString(),
    version: entry.version,
    undo_of: entry.undoOf,
    undone_by: entry.undoneBy,
  };
}

/**
 * The change log, for the server owner:
 * - `GET /api/servers/:id/changes`: applied changes, newest first, and how many proposals wait.
 * - `POST /api/servers/:id/changes/:changeId/undo`: reverses one at once.
 * @param {{ store: object, clock: { now(): number }, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function changesRouter({ store, clock, auth }) {
  const router = Router();
  const owner = [auth, loadServer(store), requireOwner];

  router.get('/api/servers/:id/changes', ...owner, (req, res) => {
    const { server } = req;
    const now = clock.now();
    const pending = [...server.changes.pending.values()].filter((c) => c.expiresAt > now).length;
    res.set('Cache-Control', 'no-store').json({
      changes: server.changes.log.map((entry) => logView(server, entry)).reverse(),
      pending,
    });
  });

  router.post('/api/servers/:id/changes/:changeId/undo', ...owner, async (req, res) => {
    const { server } = req;
    const id = req.params.changeId;
    if (!CHANGE_ID.test(id) || !server.changes.log.some((e) => e.id === id)) {
      throw errors.notFound('Change not found');
    }
    const now = clock.now();
    let entry;
    try {
      entry = await ownerUndo(server, id, {
        now,
        today: todayIn(now, APP.timeZone),
        actor: actorFromUser(req.user, req.role),
        uid: req.user.uid,
      });
    } catch (error) {
      if (error instanceof ToolError) throw new AppError(409, 'CONFLICT', error.message);
      throw error;
    }
    res.set('Cache-Control', 'no-store').json({ change: logView(server, entry) });
  });

  return router;
}
